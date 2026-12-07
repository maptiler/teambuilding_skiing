import { env } from 'cloudflare:workers';
import { expect, it } from 'vitest';
import { getTableName, is } from 'drizzle-orm';
import { SQLiteTable } from 'drizzle-orm/sqlite-core';
import * as schema from '../worker/db/schema';
import { backupToR2, TABLES } from '../worker/services/backup';
import { call } from './helpers';

it('weekly backup writes every table to the private R2 bucket', async () => {
  await call('/trip', { as: 'a@maptiler.com' });
  const key = await backupToR2(env, new Date('2027-01-04T03:00:00Z'));
  expect(key).toBe('snapshots/2027-01-04.json');
  const obj = await env.BACKUPS.get(key);
  const body = (await obj!.json()) as { tables: Record<string, unknown[]> };
  expect(Object.keys(body.tables)).toContain('participants');
  expect(body.tables.rooms!.length).toBe(14);
});

it('backs up every table: each one in worker/db/schema.ts and in the migrated database', async () => {
  const inSchema = Object.values(schema).filter((x) => is(x, SQLiteTable)).map((x) => getTableName(x as SQLiteTable));
  expect([...TABLES].sort()).toEqual([...new Set(inSchema)].sort());
  // Tables the migrations created (D1's and SQLite's own bookkeeping aside).
  const { results } = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations'").all<{ name: string }>();
  expect([...TABLES].sort()).toEqual(results.map((r) => r.name).sort());
});
