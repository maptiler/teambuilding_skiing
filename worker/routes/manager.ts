import { zValidator } from '@hono/zod-validator';
import { and, eq, ne } from 'drizzle-orm';
import { Hono } from 'hono';
import { chunkRows } from '../db/chunk';
import * as t from '../db/schema';
import type { AppEnv, Db } from '../env';
import { employeeImportSchema, managerBedSchema, participantPatchSchema, recipeOf, recipeTitle, seatSchema, shoppingTextSchema, tripSettingsSchema, vehicleAreaSchema } from '../../shared/schema';
import { groupStarts, startGroup } from '../../shared/startPlaces';
import type { AttendeeRow, ChefInput, EmployeeRow, ExcelSyncResult, Kitchen, Overview, SeatPerson, ShoppingMenu, Transport, TransportPerson } from '../../shared/types';
import { byMealOrder, inviteStatus, isVanDriver, isEverybodyMeal, menuNeedsSync, type InviteStatus } from '../../shared/constants';
import { buildAttendees } from '../services/attendees';
import { buildSeating, checkSeat, departureArea, seatAreas, vehicleArea, withoutSeat, type Direction } from '../services/seating';
import { audit } from '../services/audit';
import { checkExcel, excelStatus, syncExcel } from '../services/excel';
import { buildWorkbook, loadWorkbookData } from '../services/workbook';
import { buildKitchen, mealOf } from '../services/kitchen';
import { kitchenByPerson, loadPeople } from '../services/people';
import { buildShoppingList, eatersOf, shoppingTextOf } from '../services/shopping';
import { saveParticipant, vanDriverError } from '../services/participation';
import { fitsRoom, roomSleep } from '../../shared/rooms';
import { ensureTrip, tripPlaces } from '../services/trip';
import { toParticipant } from './mappers';

export const manager = new Hono<AppEnv>();

manager.get('/overview', async (c) => {
  const db = c.get('db');
  const trip = await ensureTrip(db);
  const [people, emps, shifts, beds, seats, meals] = await Promise.all([
    db.select().from(t.participants).where(eq(t.participants.tripId, trip.id)),
    db.select().from(t.employees).where(eq(t.employees.active, true)),
    db.select().from(t.shifts).where(eq(t.shifts.tripId, trip.id)),
    db.select().from(t.bedAssignments).where(eq(t.bedAssignments.tripId, trip.id)),
    db.select().from(t.seats).where(eq(t.seats.tripId, trip.id)),
    db.select().from(t.meals).where(eq(t.meals.tripId, trip.id)),
  ]);
  const vehicleIds = new Set((await db.select({ id: t.vehicles.id }).from(t.vehicles).where(eq(t.vehicles.tripId, trip.id))).map((v) => v.id));
  const going = people.filter((p) => p.going === 'yes');
  const kitchen = buildKitchen([], shifts, going.map((p) => p.email));
  const { nameOf } = await loadPeople(db, trip.id);
  const bedSet = new Set(beds.map((b) => b.email));
  // The three invitation statuses, as on the Invitations page: everyone on the list, plus anyone else who answered.
  const answers = new Map(people.map((p) => [p.email, p]));
  const statuses = [...new Set([...emps.map((e) => e.email), ...answers.keys()])].map((e) => inviteStatus(answers.get(e)));
  const n = (s: InviteStatus) => statuses.filter((x) => x === s).length;
  const o: Overview = {
    invited: n('invited'),
    going: n('going'),
    notGoing: n('notGoing'),
    missingShifts: kitchen.missing.length,
    withoutBed: going.filter((p) => !bedSet.has(p.email)).length,
    // Same rule as the seating plan: a seat each way, unless travelling on their own that way.
    withoutSeat: withoutSeat(going, seats, vehicleIds),
    menuChanges: meals.filter(menuNeedsSync).sort(byMealOrder).map((m) => ({
      mealId: m.id, day: m.day, slot: m.slot, menu: m.menu, changedBy: nameOf(m.menuChangedBy ?? ''), changedAt: m.menuChangedAt!,
    })),
  };
  return c.json(o);
});

manager.get('/participants', async (c) => {
  const db = c.get('db');
  const trip = await ensureTrip(db);
  const rows = await db.select().from(t.participants).where(eq(t.participants.tripId, trip.id));
  return c.json(rows.map(toParticipant));
});

/** Everyone who has started registering, alphabetical, with their answers in short, shifts and bed. */
manager.get('/attendees', async (c) => {
  const db = c.get('db');
  const trip = await ensureTrip(db);
  const [people, emps, shifts, beds, rooms] = await Promise.all([
    db.select().from(t.participants).where(eq(t.participants.tripId, trip.id)),
    db.select({ email: t.employees.email, firstName: t.employees.firstName, lastName: t.employees.lastName, active: t.employees.active }).from(t.employees),
    db.select({ email: t.shifts.email, role: t.shifts.role }).from(t.shifts).where(eq(t.shifts.tripId, trip.id)),
    db.select({ email: t.bedAssignments.email, roomId: t.bedAssignments.roomId }).from(t.bedAssignments).where(eq(t.bedAssignments.tripId, trip.id)),
    db.select({ id: t.rooms.id, name: t.rooms.name }).from(t.rooms).where(eq(t.rooms.tripId, trip.id)),
  ]);
  const { nameOf } = await loadPeople(db, trip.id);
  const rows: AttendeeRow[] = buildAttendees(people.map(toParticipant), emps, shifts, beds, rooms, nameOf);
  return c.json(rows);
});

/** Managers can fill in or correct anyone's answers (e.g. for people who never open the app). */
manager.patch('/participants/:email', zValidator('json', participantPatchSchema), async (c) => {
  const db = c.get('db');
  const trip = await ensureTrip(db);
  const email = c.req.param('email').toLowerCase();
  if (!email.endsWith('@' + c.env.ALLOWED_EMAIL_DOMAIN)) return c.json({ error: 'bad_email' }, 400);
  const patch = c.req.valid('json');
  const before = (await db.select({ licence: t.participants.licence }).from(t.participants).where(and(eq(t.participants.tripId, trip.id), eq(t.participants.email, email))))[0];
  const van = vanDriverError(before, patch);
  if (van) return c.json({ error: van }, 400);
  const row = await saveParticipant(db, trip.id, email, patch);
  await audit(db, c.get('user').email, 'participant.update', 'participant', email, patch);
  return c.json(toParticipant(row));
});

manager.get('/employees', async (c) => {
  const db = c.get('db');
  const trip = await ensureTrip(db);
  const [emps, people] = await Promise.all([
    db.select().from(t.employees),
    db.select({ email: t.participants.email, going: t.participants.going, submittedAt: t.participants.submittedAt }).from(t.participants).where(eq(t.participants.tripId, trip.id)),
  ]);
  const byEmail = new Map(people.map((p) => [p.email, p]));
  const cs = new Intl.Collator('cs', { sensitivity: 'base' });
  const listed = new Set(emps.map((e) => e.email));
  const { nameOf } = await loadPeople(db, trip.id);
  const rows: EmployeeRow[] = [
    ...emps.map((e) => ({ email: e.email, firstName: e.firstName, lastName: e.lastName, nickname: e.nickname, active: e.active, onList: true, status: inviteStatus(byEmail.get(e.email)) })),
    // People who answered without being on the list: shown (and counted on the Overview) too, at the end.
    ...people.filter((p) => !listed.has(p.email)).map((p) => ({ email: p.email, firstName: '', lastName: '', nickname: nameOf(p.email), active: true, onList: false, status: inviteStatus(p) })),
  ].sort((a, b) => Number(b.onList) - Number(a.onList) || cs.compare(a.lastName, b.lastName) || cs.compare(a.firstName, b.firstName) || cs.compare(a.email, b.email));
  return c.json(rows);
});

/**
 * Replace the invite list from the employee .xlsx (parsed in the browser, sent as JSON).
 * People missing from the new file are deactivated, not deleted, so their answers stay.
 */
manager.post('/employees/import', zValidator('json', employeeImportSchema), async (c) => {
  const db = c.get('db');
  const list = c.req.valid('json').employees.filter((e) => e.email.endsWith('@' + c.env.ALLOWED_EMAIL_DOMAIN));
  const unique = [...new Map(list.map((e) => [e.email, e])).values()];
  if (unique.length === 0) return c.json({ error: 'import_empty' }, 400);
  const now = new Date().toISOString();
  for (const chunk of chunkRows(t.employees, unique)) {
    await db.batch([
      db.insert(t.employees).values(chunk.map((e) => ({ ...e, nickname: e.nickname || null, active: true, importedAt: now }))).onConflictDoNothing(),
      ...chunk.map((e) => db.update(t.employees).set({
        firstName: e.firstName, lastName: e.lastName, active: true, importedAt: now,
        // A file with a Nickname column sets it (a blank cell clears it); a file without one keeps what is there.
        ...(e.nickname !== undefined ? { nickname: e.nickname || null } : {}),
      }).where(eq(t.employees.email, e.email))),
    ]);
  }
  // Everyone in this file got importedAt = now; anyone else is no longer on the list.
  const deactivated = await db.update(t.employees).set({ active: false })
    .where(and(eq(t.employees.active, true), ne(t.employees.importedAt, now)))
    .returning({ email: t.employees.email });
  await audit(db, c.get('user').email, 'employees.import', 'employees', null, { imported: unique.length, deactivated: deactivated.length });
  return c.json({ imported: unique.length, skipped: c.req.valid('json').employees.length - unique.length, deactivated: deactivated.length });
});

/**
 * Clear the imported invite list: every employee row goes (names included). People who already started registering
 * keep their answers; they are simply no longer on the invite list. A new import builds the list again.
 */
manager.delete('/employees', async (c) => {
  const db = c.get('db');
  const removed = await db.delete(t.employees).returning({ email: t.employees.email });
  await audit(db, c.get('user').email, 'employees.clear', 'employees', null, { removed: removed.length });
  return c.json({ removed: removed.length });
});

manager.patch('/trip', zValidator('json', tripSettingsSchema), async (c) => {
  const db = c.get('db');
  const trip = await ensureTrip(db);
  const patch = c.req.valid('json');
  const [row] = await db.update(t.trips).set(patch).where(eq(t.trips.id, trip.id)).returning();
  await audit(db, c.get('user').email, 'trip.update', 'trip', trip.id, patch);
  return c.json(row);
});

manager.get('/kitchen', async (c) => {
  const db = c.get('db');
  const trip = await ensureTrip(db);
  const [meals, shifts, people, index] = await Promise.all([
    db.select().from(t.meals).where(eq(t.meals.tripId, trip.id)),
    db.select().from(t.shifts).where(eq(t.shifts.tripId, trip.id)),
    db.select({ email: t.participants.email, going: t.participants.going }).from(t.participants).where(eq(t.participants.tripId, trip.id)),
    loadPeople(db, trip.id),
  ]);
  // People as person ids, named through /people like the attendees' kitchen.
  const body: Kitchen = kitchenByPerson(buildKitchen(
    meals.map(mealOf),
    shifts.map(({ mealId, email, role }) => ({ mealId, email, role })),
    people.filter((p) => p.going === 'yes').map((p) => p.email),
  ), index);
  return c.json(body);
});

manager.get('/shopping', async (c) => {
  const db = c.get('db');
  const trip = await ensureTrip(db);
  const [meals, ings, people, extras] = await Promise.all([
    db.select().from(t.meals).where(eq(t.meals.tripId, trip.id)),
    db.select().from(t.mealIngredients).where(eq(t.mealIngredients.tripId, trip.id)),
    db.select({ going: t.participants.going, arrive: t.participants.arrive, depart: t.participants.depart }).from(t.participants).where(eq(t.participants.tripId, trip.id)),
    db.select().from(t.shoppingExtras).where(eq(t.shoppingExtras.tripId, trip.id)),
  ]);
  return c.json(buildShoppingList(meals, ings, people, extras));
});

/**
 * Shopping per meal: every meal whose chef has given a recipe (or, from before, a menu), in meal order, with the
 * chef, the head count and the managers' shopping list as free text (see shoppingTextOf for the older lines).
 */
manager.get('/shopping/menus', async (c) => {
  const db = c.get('db');
  const trip = await ensureTrip(db);
  const [meals, shifts, lines, participants, people] = await Promise.all([
    db.select().from(t.meals).where(eq(t.meals.tripId, trip.id)),
    db.select().from(t.shifts).where(and(eq(t.shifts.tripId, trip.id), eq(t.shifts.role, 'chef'))),
    db.select().from(t.shoppingLines).where(eq(t.shoppingLines.tripId, trip.id)),
    db.select({ going: t.participants.going, arrive: t.participants.arrive, depart: t.participants.depart }).from(t.participants).where(eq(t.participants.tripId, trip.id)),
    loadPeople(db, trip.id),
  ]);
  const body: ShoppingMenu[] = meals.filter((m) => recipeTitle(m)).sort(byMealOrder).map((m) => {
    const chef = shifts.find((s) => s.mealId === m.id);
    return {
      mealId: m.id, day: m.day, slot: m.slot, menu: recipeTitle(m), chef: chef ? people.nameOf(chef.email) : null,
      eaters: eatersOf(m, participants).length, ...shoppingTextOf(m, lines),
    };
  });
  return c.json(body);
});

/** Save a meal's shopping list (free text, up to SHOPPING_TEXT_MAX characters; empty clears it). Managers only. */
manager.put('/shopping/menus/:mealId/text', zValidator('json', shoppingTextSchema), async (c) => {
  const db = c.get('db');
  const trip = await ensureTrip(db);
  const mealId = c.req.param('mealId');
  const { text } = c.req.valid('json');
  const [row] = await db.update(t.meals).set({ shoppingText: text }).where(and(eq(t.meals.tripId, trip.id), eq(t.meals.id, mealId))).returning({ id: t.meals.id });
  if (!row) return c.json({ error: 'meal_invalid' }, 404);
  await audit(db, c.get('user').email, 'shopping.text', 'meal', mealId, { length: text.length });
  return c.json({ ok: true });
});

/**
 * What each chef gave during registration, meal by meal in date order (the whole-house clean-up aside): the chef, the
 * recipe (name, link or typed text with servings) and the head count expected for the meal, so the managers can see
 * whether each chef gave enough and later work out the amounts.
 */
manager.get('/shopping/chefs', async (c) => {
  const db = c.get('db');
  const trip = await ensureTrip(db);
  const [meals, chefs, participants, people] = await Promise.all([
    db.select().from(t.meals).where(eq(t.meals.tripId, trip.id)),
    db.select().from(t.shifts).where(and(eq(t.shifts.tripId, trip.id), eq(t.shifts.role, 'chef'))),
    db.select({ going: t.participants.going, arrive: t.participants.arrive, depart: t.participants.depart }).from(t.participants).where(eq(t.participants.tripId, trip.id)),
    loadPeople(db, trip.id),
  ]);
  const body: ChefInput[] = meals.filter((m) => !isEverybodyMeal(m)).sort(byMealOrder).map((m) => {
    const chef = chefs.find((s) => s.mealId === m.id);
    return {
      mealId: m.id, day: m.day, slot: m.slot, chef: chef ? people.nameOf(chef.email) : null,
      recipe: recipeOf(m), name: recipeTitle(m), eaters: eatersOf(m, participants).length,
    };
  });
  return c.json(body);
});

/** People going, grouped by where they start, with what they bring (own car, seats) and who can drive a van. */
manager.get('/transport', async (c) => {
  const db = c.get('db');
  const trip = await ensureTrip(db);
  const [people, seats, vehicles, index] = await Promise.all([
    db.select().from(t.participants).where(and(eq(t.participants.tripId, trip.id), eq(t.participants.going, 'yes'))),
    db.select().from(t.seats).where(and(eq(t.seats.tripId, trip.id), eq(t.seats.direction, 'to'))),
    db.select().from(t.vehicles).where(eq(t.vehicles.tripId, trip.id)),
    loadPeople(db, trip.id),
  ]);
  const nameOf = index.nameOf;
  // Where the seating plan puts someone on the way to Scuol: a van by its name, an own car by its owner.
  const rideTo = (email: string): TransportPerson['rideTo'] => {
    const s = seats.find((x) => x.email === email);
    const v = s && vehicles.find((x) => x.id === s.vehicleId);
    if (!s || !v) return null;
    return { kind: v.kind, name: v.kind === 'car' && v.ownerEmail ? nameOf(v.ownerEmail) : v.name, driver: s.isDriver || s.seatIndex === 0 };
  };
  const person = (p: (typeof people)[number]): TransportPerson => ({
    email: p.email, name: nameOf(p.email), homePlace: p.homePlace, travelMode: p.travelMode,
    carSeats: p.carSeats, roofBox: p.roofBox, licence: p.licence, vanDriver: isVanDriver(p), rideTo: rideTo(p.email),
  });
  const places = tripPlaces(people);
  const body: Transport = {
    groups: groupStarts(people, places).map(({ km: _km, members, ...g }) => ({ ...g, members: members.map(person) })),
    noStart: people.filter((p) => !startGroup(p, places)).map(person),
  };
  return c.json(body);
});

/** Load what the seating plan needs for a trip. */
async function seatingData(db: Db, tripId: string) {
  const [vehicles, seats, people, wishes, index] = await Promise.all([
    db.select().from(t.vehicles).where(eq(t.vehicles.tripId, tripId)),
    db.select().from(t.seats).where(eq(t.seats.tripId, tripId)),
    db.select().from(t.participants).where(eq(t.participants.tripId, tripId)),
    db.select().from(t.rideWishes).where(eq(t.rideWishes.tripId, tripId)),
    loadPeople(db, tripId),
  ]);
  const nameOf = index.nameOf;
  // Starting places include the own cars' departure places, so a car from Olomouc makes an Olomouc area.
  const places = tripPlaces(people);
  const person = (email: string): SeatPerson => {
    const p = people.find((x) => x.email === email);
    return {
      email, name: nameOf(email),
      // The parking-lot area: the nearest starting place, or the typed place when it is not on the map.
      area: p ? departureArea(p, places) : null,
      travelMode: p?.travelMode ?? null, licence: p?.licence ?? null, vanDriver: p ? isVanDriver(p) : false,
      // Wishes are emails of colleagues, or names as typed.
      rideWith: wishes.filter((w) => w.email === email).map((w) => nameOf(w.wishEmail)),
    };
  };
  const areaOf = (v: { kind: string; fromPlace: string; ownerEmail: string | null }) =>
    vehicleArea(v, places, (email) => people.find((x) => x.email === email));
  return { vehicles, seats, people, person, vehicleArea: areaOf, areas: seatAreas(places) };
}

/** Seating plan for one direction (?direction=to|back): vehicles with driver and passengers, and who still waits for a seat. */
manager.get('/seating', async (c) => {
  const db = c.get('db');
  const trip = await ensureTrip(db);
  const direction: Direction = c.req.query('direction') === 'back' ? 'back' : 'to';
  const { vehicles, seats, people, person, vehicleArea, areas } = await seatingData(db, trip.id);
  return c.json(buildSeating(direction, vehicles, seats, people, person, vehicleArea, areas));
});

/** Park a van in another departure area: its start town is the area's town. */
manager.patch('/vehicles/:id', zValidator('json', vehicleAreaSchema), async (c) => {
  const db = c.get('db');
  const trip = await ensureTrip(db);
  const id = c.req.param('id');
  const { area } = c.req.valid('json');
  const people = await db.select().from(t.participants).where(eq(t.participants.tripId, trip.id));
  const target = seatAreas(tripPlaces(people)).find((a) => a.key === area);
  if (!target) return c.json({ error: 'vehicle_invalid' }, 400);
  const van = (await db.select().from(t.vehicles).where(and(eq(t.vehicles.tripId, trip.id), eq(t.vehicles.id, id), ne(t.vehicles.kind, 'car'))))[0];
  if (!van) return c.json({ error: 'vehicle_invalid' }, 404);
  await db.update(t.vehicles).set({ fromPlace: area }).where(and(eq(t.vehicles.tripId, trip.id), eq(t.vehicles.id, id)));
  await audit(db, c.get('user').email, 'vehicle.area', 'vehicle', id, { area });
  return c.json({ ok: true });
});

/** Move someone into a seat (as driver or passenger) or out of any vehicle, for one direction. */
manager.put('/seats', zValidator('json', seatSchema), async (c) => {
  const db = c.get('db');
  const trip = await ensureTrip(db);
  const move = c.req.valid('json');
  const { vehicles, seats, people } = await seatingData(db, trip.id);
  const error = checkSeat(move, people.find((p) => p.email === move.email), vehicles, seats);
  if (error) return c.json({ error }, 409);
  const where = and(eq(t.seats.tripId, trip.id), eq(t.seats.direction, move.direction), eq(t.seats.email, move.email));
  if (move.vehicleId === null) await db.delete(t.seats).where(where);
  else {
    const set = { vehicleId: move.vehicleId, seatIndex: move.seatIndex, isDriver: move.seatIndex === 0 };
    try {
      await db.insert(t.seats).values({ tripId: trip.id, direction: move.direction, email: move.email, ...set })
        .onConflictDoUpdate({ target: [t.seats.tripId, t.seats.direction, t.seats.email], set });
    } catch (e) {
      // Someone took that seat in the meantime (unique index seat_once). Drizzle keeps D1's message in `cause`.
      if (/seat_index|seat_once/.test(String((e as { cause?: unknown }).cause ?? e))) return c.json({ error: 'seat_taken' }, 409);
      throw e;
    }
  }
  await audit(db, c.get('user').email, 'seat.update', 'seat', move.email, move);
  return c.json({ ok: true });
});

/**
 * Accommodation: a manager places someone going in a free bed, moves them, or (bed null) takes them out of their bed.
 * The organisers' override: a bed held for a wished roommate can be given away (the hold moves on), and snorers can go
 * among non-snorers after a confirmation (409 snore_override first). Ladies-only rooms are the ladies' own: nobody is
 * placed in, moved out of or removed from them here (409 ladies_room_self_managed).
 */
manager.put('/beds', zValidator('json', managerBedSchema), async (c) => {
  const db = c.get('db');
  const trip = await ensureTrip(db);
  const { person, bed, confirm } = c.req.valid('json');
  const people = await loadPeople(db, trip.id);
  const email = person.includes('@') ? person.toLowerCase() : people.emailOf(person);
  const p = email ? (await db.select().from(t.participants).where(and(eq(t.participants.tripId, trip.id), eq(t.participants.email, email))))[0] : undefined;
  if (!email || p?.going !== 'yes') return c.json({ error: 'not_going' }, 409);
  const [rooms, beds] = await Promise.all([
    db.select().from(t.rooms).where(eq(t.rooms.tripId, trip.id)),
    db.select().from(t.bedAssignments).where(eq(t.bedAssignments.tripId, trip.id)),
  ]);
  const ladies = (roomId: string) => !!rooms.find((r) => r.id === roomId)?.ladiesOnly;
  const current = beds.find((b) => b.email === email);
  if (current && ladies(current.roomId) && (!bed || bed.roomId !== current.roomId || bed.bedIndex !== current.bedIndex)) return c.json({ error: 'ladies_room_self_managed' }, 409);
  const mine = and(eq(t.bedAssignments.tripId, trip.id), eq(t.bedAssignments.email, email));
  if (bed) {
    const room = rooms.find((r) => r.id === bed.roomId);
    if (!room || bed.bedIndex >= room.beds + room.extraBeds) return c.json({ error: 'bed_invalid' }, 400);
    if (room.ladiesOnly) return c.json({ error: 'ladies_room_self_managed' }, 409);
    const other = beds.find((b) => b.roomId === bed.roomId && b.bedIndex === bed.bedIndex);
    if (other && other.email !== email) return c.json({ error: 'bed_taken' }, 409);
    const snorers = new Set((await db.select({ email: t.participants.email }).from(t.participants)
      .where(and(eq(t.participants.tripId, trip.id), eq(t.participants.snores, true)))).map((r) => r.email));
    const others = roomSleep(beds, (e) => snorers.has(e), email)[bed.roomId];
    if (!fitsRoom(others, p.snores) && !confirm) return c.json({ error: 'snore_override', snores: p.snores }, 409);
    try {
      await db.batch([db.delete(t.bedAssignments).where(mine), db.insert(t.bedAssignments).values({ tripId: trip.id, roomId: bed.roomId, bedIndex: bed.bedIndex, email })]);
    } catch {
      return c.json({ error: 'bed_taken' }, 409); // taken a moment ago (primary key on the bed)
    }
  } else {
    await db.delete(t.bedAssignments).where(mine);
  }
  await audit(db, c.get('user').email, 'bed.place', 'participant', email, { bed, confirm: !!confirm });
  return c.json({ ok: true });
});

/** A manager has gone through a chef's new menu with the chef (ingredients updated by hand): clear the flag. */
manager.post('/meals/:id/synced', async (c) => {
  const db = c.get('db');
  const trip = await ensureTrip(db);
  const mealId = c.req.param('id');
  await db.update(t.meals).set({ menuSyncedAt: new Date().toISOString() }).where(and(eq(t.meals.tripId, trip.id), eq(t.meals.id, mealId)));
  await audit(db, c.get('user').email, 'meal.menu_synced', 'meal', mealId);
  return c.json({ ok: true });
});

/** "Update my Excel": whether it is set up and when it last wrote or checked the sheet. */
manager.get('/excel', async (c) => c.json(await excelStatus(c.env, c.get('db'))));

/**
 * The workbook as it would be written to the Google Sheet (tabs with their rows), read-only and without Google, so it
 * can be looked at or pasted by hand before the service account exists.
 */
manager.get('/excel/preview', async (c) => {
  const db = c.get('db');
  const trip = await ensureTrip(db);
  return c.json({ tabs: buildWorkbook(await loadWorkbookData(db, trip.id)) });
});

/**
 * Set-up check for "Update my Excel" when the sync fails: which secrets are set (not their values), the service
 * account's email, and each Google call the sync needs with Google's reason. Read-only.
 */
manager.get('/excel/check', async (c) => c.json(await checkExcel(c.env)));

/** The manager's "Update my Excel" button: writes the sheet now if the data changed (at most once a minute). */
manager.post('/excel/sync', async (c) => {
  const db = c.get('db');
  const outcome = await syncExcel(c.env, db);
  if (outcome === 'off') return c.json({ error: 'excel_off' }, 503);
  if (outcome === 'busy') return c.json({ error: 'excel_busy' }, 429);
  if (outcome === 'failed') return c.json({ error: 'excel_failed' }, 502);
  await audit(db, c.get('user').email, 'excel.sync', 'excel', null, { outcome });
  return c.json({ ...(await excelStatus(c.env, db)), outcome } satisfies ExcelSyncResult);
});
