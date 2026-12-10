import { env, exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import wranglerText from '../wrangler.jsonc?raw';
import { API_BASE_PATH, APP_BASE_PATH, APP_ROOT } from '../shared/constants';
import { safeReturnPath } from '../worker/auth/returnPath';
import { BACKUP_CRON, EXCEL_CRON } from '../worker/index';
import { BASE, call } from './helpers';

/** wrangler.jsonc without comments (string contents such as "https://..." are kept). */
const wrangler = JSON.parse(wranglerText.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_m: string, str?: string) => str ?? '')) as {
  assets: { base_path?: string; run_worker_first: string[]; not_found_handling: string };
  vars: { PUBLIC_BASE_URL: string };
  triggers: { crons: string[] };
  keep_vars?: boolean;
};

describe('app base path', () => {
  it('wrangler.jsonc serves the app and the API at the paths in shared/constants.ts', () => {
    expect(wrangler.assets.base_path ?? '').toBe(APP_BASE_PATH);
    expect(wrangler.assets.run_worker_first).toContain(`${API_BASE_PATH}/*`);
    expect(wrangler.assets.not_found_handling).toBe('single-page-application');
    // PUBLIC_BASE_URL is an origin: the paths are added from the constants.
    expect(new URL(wrangler.vars.PUBLIC_BASE_URL).origin).toBe(wrangler.vars.PUBLIC_BASE_URL);
  });

  it('answers the health check under the API base path', async () => {
    expect(BASE.endsWith(API_BASE_PATH)).toBe(true);
    expect((await call('/health')).json).toEqual({ ok: true });
  });

  it('an unknown API path gets the API 404, not the app', async () => {
    const r = await call('/no-such-endpoint', { as: 'attendee@maptiler.com' });
    expect(r.status).toBe(404);
    expect(r.json).toEqual({ error: 'not found' });
  });

  it('sign-in without Google sends the browser to the app root', async () => {
    const res = await exports.default.fetch(new Request(`${BASE}/auth/login?returnTo=${APP_ROOT}manager`, { redirect: 'manual' }));
    expect(env.AUTH_MODE).toBe('dev');
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(APP_ROOT);
  });
});

describe('sign-in return path', () => {
  it('keeps paths inside the app', () => {
    expect(safeReturnPath(`${APP_ROOT}manager/kitchen`)).toBe(`${APP_ROOT}manager/kitchen`);
    expect(safeReturnPath(`${APP_ROOT}questionnaire?step=2#top`)).toBe(`${APP_ROOT}questionnaire?step=2#top`);
    expect(safeReturnPath(APP_ROOT)).toBe(APP_ROOT);
  });

  it('falls back to the app root for anything else', () => {
    for (const to of [
      undefined, null, '', 'manager', 'https://evil.example/', '//evil.example/', '///evil.example/',
      '/\\evil.example/', '/\\/evil.example/', '/\t/evil.example/', '/\n/evil.example/', 'javascript:alert(1)',
    ]) {
      expect(safeReturnPath(to), JSON.stringify(to)).toBe(APP_ROOT);
    }
  });
});

describe('dashboard variables', () => {
  it('wrangler deploy keeps variables added in the Cloudflare dashboard', () => {
    expect(wrangler.keep_vars).toBe(true);
  });
});

describe('cron triggers', () => {
  it('wrangler.jsonc runs the weekly backup and the hourly "Update my Excel" the Worker expects', () => {
    expect([...wrangler.triggers.crons].sort()).toEqual([BACKUP_CRON, EXCEL_CRON].sort());
  });
});
