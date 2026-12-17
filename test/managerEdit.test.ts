import { describe, expect, it } from 'vitest';
import { call } from './helpers';

const M = 'manager@maptiler.com'; // in MANAGER_EMAILS (vitest.config.ts)
const closeReg = () => call('/manager/trip', { as: M, method: 'PATCH', body: { registrationOverride: 'closed' } });
const openReg = () => call('/manager/trip', { as: M, method: 'PATCH', body: { registrationOverride: 'open' } });
const edit = (email: string, body: object) => call(`/manager/participants/${email}`, { as: M, method: 'PATCH', body });
const seatingTo = async () => (await call('/manager/seating?direction=to', { as: M })).json as { vehicles: { id: string; slots: ({ email: string } | null)[] }[] };

describe('a manager changes someone else\'s attendance', () => {
  it('an own car hidden on the way there (owner arriving on their own) appears once the manager sets an arrival day', async () => {
    const owner = 'edit.carowner@maptiler.com';
    const car = `car:${owner}`;
    await openReg();
    await call('/me/participant', { as: owner, method: 'PATCH', body: { going: 'yes', arrive: 'own', depart: 'Wed', travelMode: 'car', carSeats: 4, homePlace: 'Brno', ladiesRoom: false } });
    expect((await seatingTo()).vehicles.some((v) => v.id === car)).toBe(false);

    // Registration closed: the attendee cannot change it any more, a manager still can.
    await closeReg();
    const r = await edit(owner, { arrive: 'Sat' });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ email: owner, arrive: 'Sat', travelMode: 'car' });
    const v = (await seatingTo()).vehicles.find((x) => x.id === car);
    expect(v?.slots[0]?.email).toBe(owner);
    await openReg();
  });

  it('lists everyone\'s answers for the edit form', async () => {
    const who = 'edit.listed@maptiler.com';
    await edit(who, { going: 'yes', arrive: 'Sun', depart: 'Wed' });
    const list = (await call('/manager/participants', { as: M })).json as { email: string; arrive: string }[];
    expect(list.find((p) => p.email === who)?.arrive).toBe('Sun');
  });

  it('attendees cannot use it', async () => {
    expect((await call('/manager/participants/edit.other@maptiler.com', { as: 'edit.attendee@maptiler.com', method: 'PATCH', body: { going: 'no' } })).status).toBe(403);
  });
});
