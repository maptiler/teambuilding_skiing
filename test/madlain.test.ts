import { env } from 'cloudflare:workers';
import { expect, it } from 'vitest';
import madlainMigration from '../migrations/0015_madlain_room.sql?raw';
import template from '../seed/trip-template.json';
import { call } from './helpers';

const M = 'manager@maptiler.com';
const room = () => env.DB.prepare("SELECT name, building, floor, beds, extra_beds, ladies_only FROM rooms WHERE id = 'madlain'").all();

it('Madlain is in the template: Altbau upper floor, 2 beds', () => {
  expect(template.rooms.find((r) => r.id === 'madlain')).toEqual({ id: 'madlain', name: 'Madlain', building: 'Altbau', floor: 'up', beds: 2, extraBeds: 0, ladiesOnly: false });
});

it('the migration adds Madlain to a trip created before it, and running it twice changes nothing', async () => {
  await call('/trip', { as: 'a@maptiler.com' });
  // A trip from before: no Madlain.
  await env.DB.prepare("DELETE FROM rooms WHERE id = 'madlain'").run();
  expect((await room()).results).toHaveLength(0);
  for (let i = 0; i < 2; i++) await env.DB.prepare(madlainMigration).run();
  expect((await room()).results).toEqual([{ name: 'Madlain', building: 'Altbau', floor: 'up', beds: 2, extra_beds: 0, ladies_only: 0 }]);
  expect((await call('/trip', { as: 'a@maptiler.com' })).json.rooms.filter((r: { id: string }) => r.id === 'madlain')).toHaveLength(1);
});

it('both Madlain beds can be booked, and there is no third', async () => {
  await call('/manager/trip', { as: M, method: 'PATCH', body: { registrationOverride: 'open' } });
  const people = ['first.sleeper@maptiler.com', 'second.sleeper@maptiler.com', 'third.sleeper@maptiler.com'];
  for (const who of people) await call('/me/participant', { as: who, method: 'PATCH', body: { going: 'yes', snores: false } });
  expect((await call('/me/bed', { as: people[0]!, method: 'PUT', body: { roomId: 'madlain', bedIndex: 0 } })).status).toBe(200);
  expect((await call('/me/bed', { as: people[1]!, method: 'PUT', body: { roomId: 'madlain', bedIndex: 1 } })).status).toBe(200);
  expect(await call('/me/bed', { as: people[2]!, method: 'PUT', body: { roomId: 'madlain', bedIndex: 2 } })).toMatchObject({ status: 400, json: { error: 'bed_invalid' } });
});
