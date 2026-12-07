import { describe, expect, it } from 'vitest';
import { call } from './helpers';

const ATTENDEE = 'attendee@maptiler.com';
const MANAGER = 'manager@maptiler.com';

describe('auth', () => {
  it('rejects anonymous requests', async () => {
    expect((await call('/me')).status).toBe(401);
  });
  it('rejects non-company emails in dev mode', async () => {
    expect((await call('/me', { as: 'someone@gmail.com' })).status).toBe(401);
  });
  it('dev mode only works on localhost', async () => {
    expect((await call('/me', { as: ATTENDEE, host: 'skiing.maptiler.dev' })).status).toBe(401);
  });
  it('identifies managers from MANAGER_EMAILS', async () => {
    expect((await call('/me', { as: ATTENDEE })).json.isManager).toBe(false);
    expect((await call('/me', { as: MANAGER })).json.isManager).toBe(true);
  });
  it('blocks manager endpoints for attendees', async () => {
    expect((await call('/manager/overview', { as: ATTENDEE })).status).toBe(403);
    expect((await call('/manager/overview', { as: MANAGER })).status).toBe(200);
  });
  it('requires the CSRF header on sign-out too', async () => {
    expect((await call('/auth/logout', { as: ATTENDEE, method: 'POST', csrf: false })).status).toBe(403);
    expect((await call('/auth/logout', { as: ATTENDEE, method: 'POST' })).status).toBe(200);
  });
  it('requires the CSRF header on writes', async () => {
    const r = await call('/me/participant', { as: ATTENDEE, method: 'PATCH', body: { going: 'yes' }, csrf: false });
    expect(r.status).toBe(403);
  });
});

describe('trip template', () => {
  it('creates the trip with rooms, meals and vans on first use', async () => {
    const { json } = await call('/trip', { as: ATTENDEE });
    expect(json.rooms.length).toBe(14);
    expect(json.meals.length).toBe(10);
    // Three rented vans from Brno: the cargo van (2 + 3 seats) and two passenger vans (2 + 3 + 3).
    expect(json.vehicles.filter((v: { kind: string }) => v.kind !== 'car').map((v: { kind: string; seats: number }) => [v.kind, v.seats]))
      .toEqual([['cargo', 5], ['van', 8], ['van', 8]]);
  });
});

describe('questionnaire', () => {
  it('saves partial answers and validates input', async () => {
    await call('/manager/trip', { as: MANAGER, method: 'PATCH', body: { registrationOverride: 'open' } });
    const ok = await call('/me/participant', { as: ATTENDEE, method: 'PATCH', body: { going: 'yes', arrive: 'Sat', diet: ['vegan'] } });
    expect(ok.status).toBe(200);
    expect(ok.json).toMatchObject({ email: ATTENDEE, going: 'yes', diet: ['vegan'] });
    const bad = await call('/me/participant', { as: ATTENDEE, method: 'PATCH', body: { going: 'perhaps' } });
    expect(bad.status).toBe(400);
    const extra = await call('/me/participant', { as: ATTENDEE, method: 'PATCH', body: { submittedAt: 'x' } });
    expect(extra.status).toBe(400);
  });
  it('takes the attendance answers: yes/no, arrival day or on my own, ski pass days', async () => {
    await call('/manager/trip', { as: MANAGER, method: 'PATCH', body: { registrationOverride: 'open' } });
    const ok = await call('/me/participant', { as: ATTENDEE, method: 'PATCH', body: { going: 'yes', arrive: 'own', activities: ['xc', 'skate'], skipassDays: 2 } });
    expect(ok.status).toBe(200);
    expect(ok.json).toMatchObject({ arrive: 'own', activities: ['xc', 'skate'], skipassDays: 2 });
    expect(ok.json).not.toHaveProperty('skipass');
    for (const body of [{ going: 'maybe' }, { arrive: 'Mon' }, { skipassDays: 3 }, { skipass: true }]) {
      expect((await call('/me/participant', { as: ATTENDEE, method: 'PATCH', body })).status).toBe(400);
    }
  });
  it('groups people going by start place: counts for attendees, people for managers', async () => {
    await call('/manager/trip', { as: MANAGER, method: 'PATCH', body: { registrationOverride: 'open' } });
    await call('/me/participant', { as: ATTENDEE, method: 'PATCH', body: { going: 'yes', homePlace: 'Brno-Líšeň', homeLon: 16.69, homeLat: 49.21, travelMode: 'ride' } });
    const counts = await call('/start-groups', { as: ATTENDEE });
    expect(counts.json).toContainEqual({ key: 'brno', name: 'Brno', count: 1 });
    expect(JSON.stringify(counts.json)).not.toContain(ATTENDEE);
    expect((await call('/manager/transport', { as: ATTENDEE })).status).toBe(403);
    const tr = await call('/manager/transport', { as: MANAGER });
    expect(tr.json.groups[0]).toMatchObject({ key: 'brno', members: [{ email: ATTENDEE, homePlace: 'Brno-Líšeň', travelMode: 'ride' }] });
  });
  it('lets only the chef of a meal (or a manager) write its menu', async () => {
    await call('/manager/trip', { as: MANAGER, method: 'PATCH', body: { registrationOverride: 'open' } });
    await call('/me/participant', { as: ATTENDEE, method: 'PATCH', body: { going: 'yes', arrive: 'Sat' } });
    const menu = { menu: 'Risotto with mushrooms' };
    expect((await call('/meals/tue-d/menu', { as: ATTENDEE, method: 'PUT', body: menu })).status).toBe(403);
    await call('/me/shifts', { as: ATTENDEE, method: 'PUT', body: { shifts: [{ mealId: 'tue-d', role: 'chef' }] } });
    expect((await call('/meals/tue-d/menu', { as: ATTENDEE, method: 'PUT', body: menu })).status).toBe(200);
    const trip = await call('/trip', { as: ATTENDEE });
    const meal = (id: string) => trip.json.meals.find((m: { id: string }) => m.id === id);
    expect(meal('tue-d').menu).toBe(menu.menu);
    expect(meal('mon-d').menu).toBe(''); // blank until a chef writes it; the template dish stays for planning
    expect(meal('mon-d').dish).not.toBe('');
    expect((await call('/meals/wed-c/menu', { as: MANAGER, method: 'PUT', body: menu })).status).toBe(404);
    expect((await call('/meals/sat-d/menu', { as: MANAGER, method: 'PUT', body: { menu: 'Soup' } })).status).toBe(200);
  });
  it('flags a chef\'s menu change for the managers until they mark the ingredients synced', async () => {
    await call('/manager/trip', { as: MANAGER, method: 'PATCH', body: { registrationOverride: 'open' } });
    await call('/me/participant', { as: ATTENDEE, method: 'PATCH', body: { going: 'yes', arrive: 'Sat' } });
    await call('/me/shifts', { as: ATTENDEE, method: 'PUT', body: { shifts: [{ mealId: 'mon-d', role: 'chef' }] } });
    await call('/meals/mon-d/menu', { as: ATTENDEE, method: 'PUT', body: { menu: 'Svíčková' } });
    const before = await call('/manager/overview', { as: MANAGER });
    expect(before.json.menuChanges).toContainEqual(expect.objectContaining({ mealId: 'mon-d', menu: 'Svíčková' }));
    expect((await call('/manager/meals/mon-d/synced', { as: ATTENDEE, method: 'POST' })).status).toBe(403);
    expect((await call('/manager/meals/mon-d/synced', { as: MANAGER, method: 'POST' })).status).toBe(200);
    const pending = (await call('/manager/overview', { as: MANAGER })).json.menuChanges.map((m: { mealId: string }) => m.mealId);
    expect(pending).not.toContain('mon-d');
    // A manager's own edit counts as synced (here it also settles the chef's earlier tue-d change).
    await call('/meals/tue-d/menu', { as: MANAGER, method: 'PUT', body: { menu: 'Pasta' } });
    expect((await call('/manager/overview', { as: MANAGER })).json.menuChanges).toEqual([]);
  });
  it('holds a bed for a wished roommate, keeps others off it, and lets the roommate take it', async () => {
    const mate = 'mate@maptiler.com', other = 'other@maptiler.com';
    await call('/manager/trip', { as: MANAGER, method: 'PATCH', body: { registrationOverride: 'open' } });
    for (const who of [ATTENDEE, mate, other]) await call('/me/participant', { as: who, method: 'PATCH', body: { going: 'yes', ladiesRoom: false } });
    await call('/me/bed', { as: ATTENDEE, method: 'PUT', body: { roomId: 'uors', bedIndex: 0 } });
    await call('/me/roommates', { as: ATTENDEE, method: 'PUT', body: { emails: [mate] } });
    const idOf = async (email: string) => (await call('/me', { as: email })).json.id as string;
    const [mateId, myId] = [await idOf(mate), await idOf(ATTENDEE)];
    const holds = (await call('/bed-holds', { as: other })).json;
    const hold = holds.find((h: { forPerson: string }) => h.forPerson === mateId);
    expect(hold).toMatchObject({ roomId: 'uors', byPerson: myId });
    const spot = { roomId: hold.roomId, bedIndex: hold.bedIndex };
    expect((await call('/me/bed', { as: other, method: 'PUT', body: spot })).status).toBe(409);
    expect((await call('/me/bed', { as: mate, method: 'PUT', body: spot })).status).toBe(200);
    expect((await call('/bed-holds', { as: other })).json.some((h: { forPerson: string }) => h.forPerson === mateId)).toBe(false);
  });
  it('shows my ride: no seat yet, then my own car with me driving', async () => {
    const driver = 'driver@maptiler.com';
    await call('/manager/trip', { as: MANAGER, method: 'PATCH', body: { registrationOverride: 'open' } });
    await call('/me/participant', { as: driver, method: 'PATCH', body: { going: 'yes', travelMode: 'ride' } });
    expect((await call('/me/ride', { as: driver })).json).toEqual({ to: null, back: null });
    await call('/me/participant', { as: driver, method: 'PATCH', body: { travelMode: 'car', carSeats: 4, homePlace: 'Brno' } });
    const ride = (await call('/me/ride', { as: driver })).json;
    expect(ride.to).toMatchObject({ kind: 'car', isDriver: true, others: [] });
  });
  it('requires a cooking and a cleaning shift to submit when going', async () => {
    await call('/manager/trip', { as: MANAGER, method: 'PATCH', body: { registrationOverride: 'open' } });
    await call('/me/participant', { as: ATTENDEE, method: 'PATCH', body: { going: 'yes' } });
    expect((await call('/me/submit', { as: ATTENDEE, method: 'POST' })).status).toBe(400);
    await call('/me/shifts', { as: ATTENDEE, method: 'PUT', body: { shifts: [{ mealId: 'sun-d', role: 'cook' }, { mealId: 'mon-d', role: 'clean' }] } });
    const r = await call('/me/submit', { as: ATTENDEE, method: 'POST' });
    expect(r.status).toBe(200);
    expect(r.json.submittedAt).toBeTruthy();
  });
  it('cannot submit without answering whether you come', async () => {
    await call('/manager/trip', { as: MANAGER, method: 'PATCH', body: { registrationOverride: 'open' } });
    await call('/me/participant', { as: 'quiet@maptiler.com', method: 'PATCH', body: { step: 2 } });
    const r = await call('/me/submit', { as: 'quiet@maptiler.com', method: 'POST' });
    expect(r).toMatchObject({ status: 400, json: { error: 'going_required' } });
  });
  it('rejects a cooking shift on the clean-up slot and full slots', async () => {
    await call('/manager/trip', { as: MANAGER, method: 'PATCH', body: { registrationOverride: 'open' } });
    await call('/me/participant', { as: ATTENDEE, method: 'PATCH', body: { going: 'yes', arrive: 'Sat' } });
    const r = await call('/me/shifts', { as: ATTENDEE, method: 'PUT', body: { shifts: [{ mealId: 'wed-c', role: 'cook' }] } });
    expect(r).toMatchObject({ status: 409, json: { error: 'shift_role_invalid' } });
  });
  it('changing to not going withdraws the registration and frees shifts and bed', async () => {
    await call('/manager/trip', { as: MANAGER, method: 'PATCH', body: { registrationOverride: 'open' } });
    const who = 'leaver@maptiler.com';
    await call('/me/participant', { as: who, method: 'PATCH', body: { going: 'yes', arrive: 'Sat' } });
    await call('/me/shifts', { as: who, method: 'PUT', body: { shifts: [{ mealId: 'sun-d', role: 'cook' }, { mealId: 'mon-d', role: 'clean' }] } });
    expect((await call('/me/bed', { as: who, method: 'PUT', body: { roomId: 'manader', bedIndex: 0 } })).status).toBe(200);
    expect((await call('/me/submit', { as: who, method: 'POST' })).status).toBe(200);
    const r = await call('/me/participant', { as: who, method: 'PATCH', body: { going: 'no' } });
    expect(r.json.submittedAt).toBeNull();
    expect((await call('/me/shifts', { as: who })).json).toEqual([]);
    expect((await call('/me/bed', { as: ATTENDEE, method: 'PUT', body: null })).status).toBe(200);
    await call('/me/participant', { as: ATTENDEE, method: 'PATCH', body: { going: 'yes' } });
    expect((await call('/me/bed', { as: ATTENDEE, method: 'PUT', body: { roomId: 'manader', bedIndex: 0 } })).status).toBe(200);
  });
  it('people who chose a ladies-only room take beds there, one each', async () => {
    await call('/manager/trip', { as: MANAGER, method: 'PATCH', body: { registrationOverride: 'open' } });
    const who = 'lady@maptiler.com';
    await call('/me/participant', { as: who, method: 'PATCH', body: { going: 'yes', ladiesRoom: true } });
    expect((await call('/me/bed', { as: who, method: 'PUT', body: { roomId: 'lischana', bedIndex: 0 } })).status).toBe(200);
    // Taken stays taken; the next bed is free for the next one who chose it.
    await call('/me/participant', { as: 'other.lady@maptiler.com', method: 'PATCH', body: { going: 'yes', ladiesRoom: true } });
    expect((await call('/me/bed', { as: 'other.lady@maptiler.com', method: 'PUT', body: { roomId: 'lischana', bedIndex: 0 } })).status).toBe(409);
    expect((await call('/me/bed', { as: 'other.lady@maptiler.com', method: 'PUT', body: { roomId: 'lischana', bedIndex: 1 } })).status).toBe(200);
  });
  it('blocks attendee edits when registration is closed', async () => {
    await call('/manager/trip', { as: MANAGER, method: 'PATCH', body: { registrationOverride: 'closed' } });
    expect((await call('/me/participant', { as: ATTENDEE, method: 'PATCH', body: { going: 'no' } })).status).toBe(409);
    expect((await call('/me/participant', { as: MANAGER, method: 'PATCH', body: { going: 'no' } })).status).toBe(200);
  });
  it('start over deletes my answers', async () => {
    await call('/manager/trip', { as: MANAGER, method: 'PATCH', body: { registrationOverride: 'open' } });
    await call('/me/participant', { as: ATTENDEE, method: 'PATCH', body: { going: 'yes' } });
    const r = await call('/me/participant', { as: ATTENDEE, method: 'DELETE' });
    expect(r.json.going).toBeNull();
    expect((await call('/me/participant', { as: ATTENDEE })).json.going).toBeNull();
  });
  it('a chef who leaves the chef role takes the menu along', async () => {
    const who = 'leaving.chef@maptiler.com';
    await call('/manager/trip', { as: MANAGER, method: 'PATCH', body: { registrationOverride: 'open' } });
    await call('/me/participant', { as: who, method: 'PATCH', body: { going: 'yes', arrive: 'Sat' } });
    await call('/me/shifts', { as: who, method: 'PUT', body: { shifts: [{ mealId: 'sun-b', role: 'chef' }, { mealId: 'mon-l', role: 'clean' }] } });
    expect((await call('/meals/sun-b/menu', { as: who, method: 'PUT', body: { menu: 'Pancakes' } })).status).toBe(200);
    const menuOf = async (id: string) => ((await call('/kitchen', { as: who })).json.slots as { id: string; menu: string }[]).find((s) => s.id === id)!.menu;
    // Other shift changes keep it; switching from chef to helper on the same meal clears it.
    await call('/me/shifts', { as: who, method: 'PUT', body: { shifts: [{ mealId: 'sun-b', role: 'chef' }] } });
    expect(await menuOf('sun-b')).toBe('Pancakes');
    expect((await call('/me/shifts', { as: who, method: 'PUT', body: { shifts: [{ mealId: 'sun-b', role: 'cook' }] } })).status).toBe(200);
    expect(await menuOf('sun-b')).toBe('');
  });
  it('start over keeps the nickname, frees my shifts and clears the menu I wrote as chef', async () => {
    const who = 'fresh.start@maptiler.com';
    await call('/manager/trip', { as: MANAGER, method: 'PATCH', body: { registrationOverride: 'open' } });
    await call('/me/participant', { as: who, method: 'PATCH', body: { going: 'yes', arrive: 'Sat', nickname: 'Freshy', allergy: 'nuts' } });
    await call('/me/shifts', { as: who, method: 'PUT', body: { shifts: [{ mealId: 'sun-d', role: 'chef' }, { mealId: 'mon-b', role: 'clean' }] } });
    expect((await call('/meals/sun-d/menu', { as: who, method: 'PUT', body: { menu: 'Goulash' } })).status).toBe(200);
    const r = await call('/me/participant', { as: who, method: 'DELETE' });
    expect(r.status).toBe(200);
    const after = (await call('/me/participant', { as: who })).json;
    expect(after).toMatchObject({ nickname: 'Freshy', going: null, allergy: '', step: 0, submittedAt: null });
    expect((await call('/me/shifts', { as: who })).json).toEqual([]);
    const slots = (await call('/kitchen', { as: who })).json.slots as { id: string; menu: string; chef: string[] }[];
    expect(slots.find((s) => s.id === 'sun-d')).toMatchObject({ menu: '', chef: [] });
  });
});

describe('employees import', () => {
  it('imports company addresses, skips others, deactivates people dropped from the list', async () => {
    const first = await call('/manager/employees/import', { as: MANAGER, method: 'POST', body: { employees: [
      { email: 'a@maptiler.com', firstName: 'A', lastName: 'One' },
      { email: 'b@maptiler.com', firstName: 'B', lastName: 'Two' },
      { email: 'x@gmail.com', firstName: 'X', lastName: 'Ext' },
    ] } });
    expect(first.json).toMatchObject({ imported: 2, skipped: 1 });
    await new Promise((r) => setTimeout(r, 5));
    const second = await call('/manager/employees/import', { as: MANAGER, method: 'POST', body: { employees: [
      { email: 'a@maptiler.com', firstName: 'A', lastName: 'One' },
    ] } });
    expect(second.json.deactivated).toBe(1);
    const list = (await call('/manager/employees', { as: MANAGER })).json as { email: string; active: boolean }[];
    expect(list.find((e) => e.email === 'b@maptiler.com')?.active).toBe(false);
  });
  it('refuses a file without company addresses instead of emptying the list', async () => {
    const r = await call('/manager/employees/import', { as: MANAGER, method: 'POST', body: { employees: [{ email: 'x@gmail.com', firstName: 'X', lastName: 'Y' }] } });
    expect(r).toMatchObject({ status: 400, json: { error: 'import_empty' } });
  });
  it('is manager-only', async () => {
    const r = await call('/manager/employees/import', { as: ATTENDEE, method: 'POST', body: { employees: [{ email: 'a@maptiler.com', firstName: 'A', lastName: 'B' }] } });
    expect(r.status).toBe(403);
    expect((await call('/manager/employees', { as: ATTENDEE, method: 'DELETE' })).status).toBe(403);
  });
  it('clears the imported list but keeps answers already given', async () => {
    await call('/manager/employees/import', { as: MANAGER, method: 'POST', body: { employees: [{ email: 'c@maptiler.com', firstName: 'C', lastName: 'Three' }] } });
    await call('/manager/trip', { as: MANAGER, method: 'PATCH', body: { registrationOverride: 'open' } });
    await call('/me/participant', { as: 'c@maptiler.com', method: 'PATCH', body: { going: 'yes' } });
    const r = await call('/manager/employees', { as: MANAGER, method: 'DELETE' });
    expect(r.status).toBe(200);
    expect(r.json.removed).toBeGreaterThan(0);
    // Nobody is on the list any more; people who answered still show, marked as not on it.
    const rows = (await call('/manager/employees', { as: MANAGER })).json as { email: string; onList: boolean }[];
    expect(rows.filter((x) => x.onList)).toEqual([]);
    expect(rows.find((x) => x.email === 'c@maptiler.com')).toMatchObject({ onList: false, status: 'invited' });
    expect((await call('/me/participant', { as: 'c@maptiler.com' })).json).toMatchObject({ going: 'yes' });
    expect((await call('/manager/attendees', { as: MANAGER })).json.find((a: { email: string }) => a.email === 'c@maptiler.com')).toMatchObject({ invited: false });
  });
});

describe('manager views', () => {
  it('builds kitchen and shopping lists', async () => {
    const k = await call('/manager/kitchen', { as: MANAGER });
    expect(k.json.slots.length).toBe(10);
    const s = await call('/manager/shopping', { as: MANAGER });
    expect(s.json.length).toBeGreaterThan(20);
  });
});

describe('questionnaire steps 2-6 support', () => {
  const who = 'driver@maptiler.com';
  it('own car follows the answers and is removed when given up', async () => {
    await call('/manager/trip', { as: MANAGER, method: 'PATCH', body: { registrationOverride: 'open' } });
    await call('/me/participant', { as: who, method: 'PATCH', body: { going: 'yes', travelMode: 'car', carSeats: 4, homePlace: 'Brno' } });
    // Attendees see an own car by its owner's person id (never the email).
    const myId = (await call('/me', { as: who })).json.id;
    let vans = (await call('/trip', { as: who })).json.vehicles as { id: string; kind: string; seats: number; owner: string }[];
    expect(vans.find((v) => v.owner === myId)).toMatchObject({ id: `car:${myId}`, kind: 'car', seats: 4 });
    await call('/me/participant', { as: who, method: 'PATCH', body: { travelMode: 'ride' } });
    vans = (await call('/trip', { as: who })).json.vehicles;
    expect(vans.find((v) => v.owner === myId)).toBeUndefined();
  });
  it('gear can be claimed once; people not going cannot claim', async () => {
    await call('/manager/trip', { as: MANAGER, method: 'PATCH', body: { registrationOverride: 'open' } });
    await call('/me/participant', { as: who, method: 'PATCH', body: { going: 'yes' } });
    expect((await call('/me/gear', { as: who, method: 'PUT', body: { itemIds: ['g1', 'g2'] } })).status).toBe(200);
    await call('/me/participant', { as: 'other@maptiler.com', method: 'PATCH', body: { going: 'yes' } });
    expect((await call('/me/gear', { as: 'other@maptiler.com', method: 'PUT', body: { itemIds: ['g2'] } })).json.error).toBe('gear_taken');
    expect((await call('/me/gear', { as: 'nobody@maptiler.com', method: 'PUT', body: { itemIds: ['g3'] } })).json.error).toBe('not_going');
    await call('/me/participant', { as: who, method: 'PATCH', body: { going: 'no' } });
    expect((await call('/me/gear', { as: 'other@maptiler.com', method: 'PUT', body: { itemIds: ['g2'] } })).status).toBe(200);
  });
  it('lists people, kitchen crews and taken beds for attendees', async () => {
    await call('/manager/employees/import', { as: MANAGER, method: 'POST', body: { employees: [{ email: 'echo.tester@maptiler.com', firstName: 'Echo', lastName: 'Tester' }] } });
    // By person id, with the name everyone sees (no nickname on the list: the first name), never the email.
    const people = (await call('/people', { as: ATTENDEE })).json as Record<string, string>;
    expect(Object.values(people)).toContain('Echo');
    expect(JSON.stringify(people)).not.toContain('echo.tester@');
    expect((await call('/kitchen', { as: ATTENDEE })).json.slots.length).toBe(10);
    expect(Array.isArray((await call('/beds', { as: ATTENDEE })).json)).toBe(true);
  });
});
