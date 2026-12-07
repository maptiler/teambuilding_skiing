import { env } from 'cloudflare:workers';
import { expect, it } from 'vitest';
import template from '../seed/trip-template.json';
import { MAX_ROOMMATES } from '../shared/constants';
import { registrationState } from '../worker/services/trip';
import { call } from './helpers';

it('two first requests at once create the trip exactly once', async () => {
  await Promise.all([call('/trip', { as: 'a@maptiler.com' }), call('/trip', { as: 'b@maptiler.com' }), call('/me/participant', { as: 'c@maptiler.com' })]);
  const count = async (table: string) => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n;
  expect(await count('trips')).toBe(1);
  expect(await count('meal_ingredients')).toBe(90);
  expect(await count('shopping_extras')).toBe(11);
  expect(await count('rooms')).toBe(14);
});

it('a trip created on deploy day stays closed: registration opens on its own only on the template date', async () => {
  const trip = (await call('/trip', { as: 'a@maptiler.com' })).json;
  expect(trip.registrationOpens).toBe(template.trip.registrationOpens);
  // Registration opens on 3 Dec at 09:00 Prague time.
  expect(template.trip.registrationOpens).toBe('2026-12-03T09:00:00+01:00');
  const firstDeploy = new Date('2026-12-01T15:00:00+01:00');
  expect(registrationState({ ...trip, registrationOverride: null }, firstDeploy)).toBe('scheduled');
  expect(new Date(template.trip.registrationOpens) > firstDeploy).toBe(true);
  // Registration closes on Christmas Eve.
  expect(trip.registrationCloses).toBe('2026-12-24T23:59:00+01:00');
});

it('roommate wishes can name everyone else in the biggest room', () => {
  const biggest = Math.max(...template.rooms.map((r) => r.beds + r.extraBeds));
  expect(MAX_ROOMMATES).toBe(biggest - 1);
});
