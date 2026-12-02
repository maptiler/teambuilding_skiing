import { env } from 'cloudflare:workers';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { API_BASE_PATH } from '../shared/constants';
import { getDb } from '../worker/db/client';
import { app, EXCEL_CRON, runScheduled } from '../worker/index';
import { excelConfig, excelStatus, HISTORY_FOLDER, syncExcel } from '../worker/services/excel';
import { GOOGLE_SCOPES, serviceAccountJwt } from '../worker/services/google';
import { ensureTrip } from '../worker/services/trip';
import { buildWorkbook, loadWorkbookData, TAB_TITLES, workbookHash } from '../worker/services/workbook';
import type { ExcelCheck } from '../shared/types';
import { call } from './helpers';

// Made-up IDs and a key generated here: nothing real is involved.
const SHEET = 'test-sheet-id';
const FOLDER = 'test-trip-folder-id';
const SA_EMAIL = 'holiday-planner@test-project.iam.gserviceaccount.com';
const M = 'manager@maptiler.com';
const db = getDb(env.DB);

let publicKey: CryptoKey;
let keyJson: string;
beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'],
  )) as CryptoKeyPair;
  publicKey = pair.publicKey;
  const der = new Uint8Array((await crypto.subtle.exportKey('pkcs8', pair.privateKey)) as ArrayBuffer);
  const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...der)).replace(/(.{64})/g, '$1\n')}\n-----END PRIVATE KEY-----\n`;
  keyJson = JSON.stringify({ type: 'service_account', client_email: SA_EMAIL, private_key: pem, token_uri: 'https://oauth2.googleapis.com/token' });
});
afterEach(() => { vi.restoreAllMocks(); });

const withSecrets = () => ({ ...env, GOOGLE_SHEET_ID: SHEET, GOOGLE_DRIVE_FOLDER_ID: FOLDER, GOOGLE_SERVICE_ACCOUNT_KEY: keyJson });
const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

/** A small stand-in for Google: token endpoint, Sheets and Drive, remembering what was done. */
function fakeGoogle(o: { tabs?: string[]; files?: { id: string; parent: string; name: string; createdTime: string; folder?: boolean }[]; failOn?: string; failStatus?: number; failBody?: unknown } = {}) {
  const state = {
    tabs: o.tabs ?? ['Sheet1'],
    files: o.files ?? [],
    calls: [] as string[],
    copies: [] as { name: string; parent: string }[],
    trashed: [] as string[],
    written: null as null | { valueInputOption: string; data: { range: string; values: unknown[][] }[] },
  };
  let n = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const req = new Request(input as RequestInfo, init);
    const url = new URL(req.url);
    const body = req.method === 'GET' ? null : await req.text();
    const label = `${req.method} ${url.host}${url.pathname}`;
    state.calls.push(label);
    if (o.failOn && label.includes(o.failOn)) {
      return o.failBody === undefined ? new Response('boom', { status: 500 }) : Response.json(o.failBody, { status: o.failStatus ?? 500 });
    }
    if (url.href === 'https://oauth2.googleapis.com/token') {
      const assertion = new URLSearchParams(body!).get('assertion')!;
      const [h, c, s] = assertion.split('.');
      const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', publicKey, fromB64url(s!), new TextEncoder().encode(`${h}.${c}`));
      const claims = JSON.parse(new TextDecoder().decode(fromB64url(c!)));
      if (!ok || claims.iss !== SA_EMAIL || claims.aud !== 'https://oauth2.googleapis.com/token') return new Response('{}', { status: 400 });
      return Response.json({ access_token: 'test-token', expires_in: 3600 });
    }
    if (req.headers.get('authorization') !== 'Bearer test-token') return new Response('{}', { status: 401 });
    if (url.host === 'sheets.googleapis.com') {
      const json = body ? JSON.parse(body) : null;
      if (url.pathname.endsWith(`/${SHEET}`)) return Response.json({ sheets: state.tabs.map((title) => ({ properties: { title } })) });
      if (url.pathname.endsWith('values:batchClear')) return Response.json({});
      if (url.pathname.endsWith('values:batchUpdate')) { state.written = json; return Response.json({}); }
      if (url.pathname.endsWith(':batchUpdate')) { for (const r of json.requests) state.tabs.push(r.addSheet.properties.title); return Response.json({}); }
    }
    if (url.host === 'www.googleapis.com') {
      expect(url.searchParams.get('supportsAllDrives')).toBe('true');
      const q = url.searchParams.get('q') ?? '';
      if (req.method === 'GET' && url.pathname !== '/drive/v3/files') {
        const id = url.pathname.split('/').pop();
        if (id === FOLDER) return Response.json({ id, name: 'Trip', mimeType: 'application/vnd.google-apps.folder', driveId: 'shared-drive', capabilities: { canAddChildren: true, canListChildren: true } });
        if (id === SHEET) return Response.json({ id, name: 'Planner', mimeType: 'application/vnd.google-apps.spreadsheet', driveId: 'shared-drive', capabilities: { canEdit: true, canCopy: true } });
        return Response.json({ error: { code: 404, message: `File not found: ${id}.`, errors: [{ reason: 'notFound' }] } }, { status: 404 });
      }
      if (req.method === 'GET') {
        const parent = /'([^']+)' in parents/.exec(q)![1];
        const folders = q.includes('application/vnd.google-apps.folder');
        // The fake ignores the date filter on purpose: the app must check dates itself too.
        return Response.json({ files: state.files.filter((f) => f.parent === parent && !!f.folder === folders && !state.trashed.includes(f.id)) });
      }
      const json = body ? JSON.parse(body) : {};
      if (req.method === 'POST' && url.pathname === '/drive/v3/files') {
        const id = `folder-${++n}`;
        state.files.push({ id, parent: json.parents[0], name: json.name, createdTime: new Date().toISOString(), folder: true });
        return Response.json({ id });
      }
      if (req.method === 'POST' && url.pathname.endsWith('/copy')) {
        state.copies.push({ name: json.name, parent: json.parents[0] });
        return Response.json({ id: `copy-${++n}` });
      }
      if (req.method === 'PATCH') { expect(json).toEqual({ trashed: true }); state.trashed.push(url.pathname.split('/').pop()!); return Response.json({}); }
    }
    return new Response('not found', { status: 404 });
  });
  return state;
}

async function seedTrip() {
  await call('/manager/trip', { as: M, method: 'PATCH', body: { registrationOverride: 'open' } });
  await call('/manager/employees/import', { as: M, method: 'POST', body: { employees: [{ email: 'echo.example@maptiler.com', firstName: 'Echo', lastName: 'Example' }] } });
  const echo = 'echo.example@maptiler.com';
  await call('/me/participant', { as: echo, method: 'PATCH', body: { going: 'yes', arrive: 'Sat', depart: 'Wed', travelMode: 'ride', diet: ['vegetarian'], allergy: 'nuts' } });
  await call('/me/shifts', { as: echo, method: 'PUT', body: { shifts: [{ mealId: 'mon-d', role: 'chef' }, { mealId: 'tue-d', role: 'clean' }] } });
  await call('/meals/mon-d/menu', { as: echo, method: 'PUT', body: { menu: 'Goulash' } });
  await call('/meals/mon-d/recipe', { as: echo, method: 'PUT', body: { kind: 'text', text: '=SUM(A1) is text here', servings: 20 } });
  await call('/me/bed', { as: echo, method: 'PUT', body: { roomId: 'manader', bedIndex: 1 } });
  await call('/me/gear', { as: echo, method: 'PUT', body: { itemIds: ['g1'] } });
  await call('/manager/seats', { as: M, method: 'PUT', body: { direction: 'to', email: echo, vehicleId: 'v1', seatIndex: 2 } });
  await call('/manager/shopping/menus/mon-d/text', { as: M, method: 'PUT', body: { text: 'Beef 4 kg (CZ)\nOnions 2 kg' } });
}

describe('the workbook', () => {
  it('has the six tabs with a header row and the trip\'s data, by name', async () => {
    await seedTrip();
    const trip = await ensureTrip(db);
    const tabs = buildWorkbook(await loadWorkbookData(db, trip.id));
    expect(tabs.map((x) => x.title)).toEqual([...TAB_TITLES]);
    const tab = (title: string) => tabs.find((x) => x.title === title)!.rows;
    const find = (title: string, pred: (r: (string | number)[]) => boolean) => tab(title).find(pred);

    expect(tab('Attendees')[0]!.slice(0, 4)).toEqual(['Name', 'Nickname', 'Email', 'Status']);
    expect(find('Attendees', (r) => r[2] === 'echo.example@maptiler.com')).toEqual(expect.arrayContaining(['Echo Example', 'Echo', 'in progress', 'vegetarian', 'nuts', 'Manader', 'Mon · Dinner (chef), Tue · Dinner (clean)']));
    expect(find('Rooms', (r) => r[2] === 'Manader' && r[3] === 2)).toEqual(expect.arrayContaining(['Echo Example', 'echo.example@maptiler.com']));
    expect(find('Rooms', (r) => r[2] === 'Manader' && r[3] === 1)![6]).toBe('');
    // A vehicle departs from its area, without a time.
    expect(tab('Transport')[0]).toEqual(['Direction', 'Vehicle', 'Kind', 'Departs from', 'Seat', 'Role', 'Name', 'Email']);
    expect(find('Transport', (r) => r[6] === 'Echo Example')).toEqual(['to Scuol', 'Cargo van', 'cargo', 'Brno', 3, 'passenger', 'Echo Example', 'echo.example@maptiler.com']);
    expect(find('Transport', (r) => r[0] === 'back home' && r[6] === 'Echo Example')![5]).toBe('waiting for a seat');
    // Meals by day, then breakfast, lunch, dinner and the clean-up; no meal times.
    expect(tab('Kitchen')[0]!.slice(0, 3)).toEqual(['Meal', 'Menu', 'Recipe link']);
    expect(tab('Kitchen').slice(1).map((r) => r[0])).toEqual(['Sat · Dinner', 'Sun · Breakfast', 'Sun · Dinner', 'Mon · Breakfast', 'Mon · Lunch',
      'Mon · Dinner', 'Tue · Breakfast', 'Tue · Dinner', 'Wed · Breakfast', 'Wed · Clean']);
    expect(find('Kitchen', (r) => r[0] === 'Mon · Dinner')).toEqual(expect.arrayContaining(['Goulash', '=SUM(A1) is text here', 20, 'Echo Example']));
    // Per meal with a recipe: day, meal, chef, recipe, head count and the managers' shopping list (free text).
    expect(tab('Shopping')[0]).toEqual(['Day', 'Meal', 'Chef', 'Recipe', 'Head count', 'Shopping list']);
    expect(tab('Shopping').slice(1)).toEqual([['Mon', 'Dinner', 'Echo Example', 'Goulash', 1, 'Beef 4 kg (CZ)\nOnions 2 kg']]);
    expect(find('Gear', (r) => r[3] === 'echo.example@maptiler.com')![2]).toBe('Echo Example');
    // Only plain values: nothing the Sheets API cannot take.
    for (const x of tabs) for (const r of x.rows) for (const v of r) expect(['string', 'number']).toContain(typeof v);
  });

  it('hashes the same data the same way, and changed data differently', async () => {
    const trip = await ensureTrip(db);
    const a = await workbookHash(buildWorkbook(await loadWorkbookData(db, trip.id)));
    expect(await workbookHash(buildWorkbook(await loadWorkbookData(db, trip.id)))).toBe(a);
    await call('/me/participant', { as: 'echo.example@maptiler.com', method: 'PATCH', body: { allergy: 'nuts, celery' } });
    expect(await workbookHash(buildWorkbook(await loadWorkbookData(db, trip.id)))).not.toBe(a);
  });
});

describe('the service account sign-in', () => {
  it('is a JWT signed with the account\'s key for the Sheets and Drive scopes', async () => {
    const key = excelConfig(withSecrets())!.key;
    const jwt = await serviceAccountJwt(key, GOOGLE_SCOPES, new Date('2026-11-01T10:00:00Z'));
    const [h, c, s] = jwt.split('.');
    expect(JSON.parse(atob(h!.replace(/-/g, '+').replace(/_/g, '/')))).toEqual({ alg: 'RS256', typ: 'JWT' });
    expect(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', publicKey, fromB64url(s!), new TextEncoder().encode(`${h}.${c}`))).toBe(true);
    const claims = JSON.parse(new TextDecoder().decode(fromB64url(c!)));
    expect(claims).toMatchObject({ iss: SA_EMAIL, aud: 'https://oauth2.googleapis.com/token', scope: GOOGLE_SCOPES.join(' ') });
    expect(claims.exp - claims.iat).toBe(3600);
  });
});

describe('without its secrets', () => {
  it('does nothing: no Google call, the cron is a no-op, the button is off', async () => {
    const google = fakeGoogle();
    for (const missing of ['GOOGLE_SHEET_ID', 'GOOGLE_DRIVE_FOLDER_ID', 'GOOGLE_SERVICE_ACCOUNT_KEY']) {
      expect(excelConfig({ ...withSecrets(), [missing]: undefined })).toBeNull();
    }
    expect(excelConfig({ ...withSecrets(), GOOGLE_SERVICE_ACCOUNT_KEY: '{"client_email":"x"}' })).toBeNull();
    expect(await syncExcel(env, db)).toBe('off');
    await runScheduled(EXCEL_CRON, env);
    expect(google.calls).toEqual([]);
    expect((await call('/manager/excel', { as: M })).json).toMatchObject({ enabled: false, sheetUrl: null });
    expect(await call('/manager/excel/sync', { as: M, method: 'POST' })).toMatchObject({ status: 503, json: { error: 'excel_off' } });
    expect((await call('/manager/excel/sync', { as: 'echo.example@maptiler.com', method: 'POST' })).status).toBe(403);
  });
});

describe('the workbook preview', () => {
  it('shows managers the six tabs as JSON without Google (none configured here); attendees get 403', async () => {
    await seedTrip();
    const google = fakeGoogle();
    const res = await call('/manager/excel/preview', { as: M });
    expect(res.status).toBe(200);
    const tabs = res.json.tabs as { title: string; rows: (string | number)[][] }[];
    expect(tabs.map((x) => x.title)).toEqual([...TAB_TITLES]);
    expect(tabs.find((x) => x.title === 'Attendees')!.rows.some((r) => r[2] === 'echo.example@maptiler.com')).toBe(true);
    expect(google.calls).toEqual([]);
    expect((await call('/manager/excel/preview', { as: 'echo.example@maptiler.com' })).status).toBe(403);
  });
});

describe('syncing the sheet', () => {
  const t0 = new Date('2026-11-01T10:00:00Z');
  const at = (minutes: number) => new Date(t0.getTime() + minutes * 60_000);
  const hoursAgo = (h: number) => new Date(t0.getTime() - h * 3600_000).toISOString();

  it('copies the sheet into version history, then writes all six tabs; prunes copies older than 48 hours', async () => {
    const google = fakeGoogle({
      files: [
        { id: 'history', parent: FOLDER, name: HISTORY_FOLDER, createdTime: hoursAgo(200), folder: true },
        { id: 'old-copy', parent: 'history', name: 'old', createdTime: hoursAgo(49) },
        { id: 'recent-copy', parent: 'history', name: 'recent', createdTime: hoursAgo(47) },
      ],
    });
    expect(await syncExcel(withSecrets(), db, t0)).toBe('written');
    expect(google.copies).toEqual([{ name: 'Holiday Planner 2026-11-01 10:00 UTC', parent: 'history' }]);
    // The copy is made before anything is written.
    expect(google.calls.findIndex((c) => c.endsWith('/copy'))).toBeLessThan(google.calls.findIndex((c) => c.endsWith('values:batchUpdate')));
    expect(google.tabs).toEqual(['Sheet1', ...TAB_TITLES]);
    expect(google.written!.valueInputOption).toBe('RAW');
    expect(google.written!.data.map((d) => d.range)).toEqual(TAB_TITLES.map((x) => `'${x}'!A1`));
    expect(google.written!.data[0]!.values[0]![0]).toBe('Name');
    expect(google.trashed).toEqual(['old-copy']);
    const s = await excelStatus(withSecrets(), db);
    expect(s).toMatchObject({ enabled: true, lastWrittenAt: t0.toISOString(), lastError: null, sheetUrl: `https://docs.google.com/spreadsheets/d/${SHEET}/edit` });
  });

  it('runs at most once a minute', async () => {
    const google = fakeGoogle();
    expect(await syncExcel(withSecrets(), db, at(0.5))).toBe('busy');
    expect(google.calls).toEqual([]);
  });

  it('writes nothing (and keeps no copy) when nothing changed, but still prunes', async () => {
    const google = fakeGoogle({ tabs: ['Sheet1', ...TAB_TITLES], files: [{ id: 'history', parent: FOLDER, name: HISTORY_FOLDER, createdTime: hoursAgo(200), folder: true }] });
    expect(await syncExcel(withSecrets(), db, at(2))).toBe('unchanged');
    expect(google.copies).toEqual([]);
    expect(google.written).toBeNull();
    expect(google.calls.some((c) => c.startsWith('GET www.googleapis.com/drive/v3/files'))).toBe(true);
    expect((await excelStatus(withSecrets(), db)).lastWrittenAt).toBe(t0.toISOString());
  });

  it('writes again after a change, creating the history folder if it is missing', async () => {
    await call('/me/participant', { as: 'echo.example@maptiler.com', method: 'PATCH', body: { snores: true } });
    const google = fakeGoogle({ tabs: ['Sheet1', ...TAB_TITLES] });
    expect(await syncExcel(withSecrets(), db, at(4))).toBe('written');
    expect(google.calls).toContain('POST www.googleapis.com/drive/v3/files');
    expect(google.copies).toHaveLength(1);
    expect(google.calls.filter((c) => c.endsWith(`${SHEET}:batchUpdate`))).toEqual([]); // no tabs to add
  });

  it('remembers a failure for the managers, and writes on the next run', async () => {
    await call('/me/participant', { as: 'echo.example@maptiler.com', method: 'PATCH', body: { snores: false } });
    let google = fakeGoogle({ failOn: 'values:batchUpdate' });
    expect(await syncExcel(withSecrets(), db, at(6))).toBe('failed');
    expect((await excelStatus(withSecrets(), db)).lastError).toBe('Google writing tabs failed (500)');
    google = fakeGoogle({ tabs: ['Sheet1', ...TAB_TITLES] });
    expect(await syncExcel(withSecrets(), db, at(8))).toBe('written');
    expect(google.written).not.toBeNull();
    expect((await excelStatus(withSecrets(), db)).lastError).toBeNull();
  });

  it('the hourly cron runs it; the button answers with the outcome and is rate-limited', async () => {
    let google = fakeGoogle({ tabs: ['Sheet1', ...TAB_TITLES] });
    await call('/me/participant', { as: 'echo.example@maptiler.com', method: 'PATCH', body: { gearNote: 'skis' } });
    await runScheduled(EXCEL_CRON, withSecrets());
    expect(google.written).not.toBeNull();

    // The button, a minute later (real clock: the cron above ran now).
    google = fakeGoogle({ tabs: ['Sheet1', ...TAB_TITLES] });
    await env.DB.prepare("UPDATE excel_sync SET last_attempt_at = '2026-01-01T00:00:00.000Z'").run();
    const press = () => app.request(`http://localhost${API_BASE_PATH}/manager/excel/sync`, {
      method: 'POST', headers: { cookie: `hp_dev_email=${M}`, 'x-holiday-planner': '1' },
    }, withSecrets());
    const first = await press();
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ outcome: 'unchanged', enabled: true });
    const second = await press();
    expect(second.status).toBe(429);
    expect(await second.json()).toEqual({ error: 'excel_busy' });
  });

  it('keeps Google\'s reason with the failure, e.g. the Drive API not being enabled', async () => {
    await env.DB.prepare('UPDATE excel_sync SET last_attempt_at = NULL').run();
    await call('/me/participant', { as: 'echo.example@maptiler.com', method: 'PATCH', body: { gearNote: 'boots' } });
    fakeGoogle({ failOn: 'GET www.googleapis.com/drive/v3/files', failStatus: 403, failBody: DRIVE_DISABLED });
    expect(await syncExcel(withSecrets(), db, at(100))).toBe('failed');
    expect((await excelStatus(withSecrets(), db)).lastError).toBe(
      'Google listing files failed (403): accessNotConfigured: Google Drive API has not been used in project 123 before or it is disabled.',
    );
  });
});

const DRIVE_DISABLED = {
  error: { code: 403, message: 'Google Drive API has not been used in project 123 before or it is disabled.', errors: [{ reason: 'accessNotConfigured' }], status: 'PERMISSION_DENIED' },
};

describe('the set-up check', () => {
  const check = (e: object, as = M) => app.request(`http://localhost${API_BASE_PATH}/manager/excel/check`, { headers: { cookie: `hp_dev_email=${as}` } }, e);

  it('names the missing secrets and calls nothing; never shows a secret\'s value; managers only', async () => {
    const google = fakeGoogle();
    const res = await check({ ...withSecrets(), GOOGLE_DRIVE_FOLDER_ID: undefined, GOOGLE_SERVICE_ACCOUNT_KEY: '{"client_email":"x"}' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      secrets: { GOOGLE_SHEET_ID: true, GOOGLE_DRIVE_FOLDER_ID: false, GOOGLE_SERVICE_ACCOUNT_KEY: 'invalid' },
      serviceAccount: null, sheetId: null, folderId: null, steps: [],
    });
    expect(google.calls).toEqual([]);
    const ok = await (await check(withSecrets())).text();
    expect(ok).not.toContain('PRIVATE KEY');
    expect(ok).not.toContain('test-token');
    expect((await check(withSecrets(), 'echo.example@maptiler.com')).status).toBe(403);
  });

  it('runs each Google call the sync needs and writes nothing', async () => {
    const google = fakeGoogle({ tabs: ['Sheet1', 'Attendees'] });
    const body = (await (await check(withSecrets())).json()) as ExcelCheck;
    expect(body).toMatchObject({ serviceAccount: SA_EMAIL, sheetId: SHEET, folderId: FOLDER });
    expect(body.steps).toEqual([
      { step: 'sign-in', ok: true, detail: 'access token received' },
      { step: 'trip folder', ok: true, detail: '"Trip"' },
      { step: 'list trip folder', ok: true, detail: '0 item(s)' },
      { step: 'sheet', ok: true, detail: '"Planner"' },
      { step: 'sheet tabs', ok: true, detail: 'Sheet1, Attendees' },
    ]);
    expect(google.calls.every((c) => c.startsWith('GET ') || c === 'POST oauth2.googleapis.com/token')).toBe(true);
  });

  it('shows Google\'s reason for a failing call and goes on with the others', async () => {
    fakeGoogle({ failOn: 'GET www.googleapis.com/drive/v3/files', failStatus: 403, failBody: DRIVE_DISABLED });
    const body = (await (await check(withSecrets())).json()) as ExcelCheck;
    expect(body.steps.map((s) => [s.step, s.ok])).toEqual([
      ['sign-in', true], ['trip folder', false], ['list trip folder', false], ['sheet', false], ['sheet tabs', true],
    ]);
    expect(body.steps[2]!.detail).toBe('Google listing files failed (403): accessNotConfigured: Google Drive API has not been used in project 123 before or it is disabled.');
  });

  it('stops after a failed sign-in, with the token endpoint\'s reason', async () => {
    fakeGoogle({ failOn: 'oauth2.googleapis.com/token', failStatus: 400, failBody: { error: 'invalid_grant', error_description: 'Invalid JWT Signature.' } });
    const body = (await (await check(withSecrets())).json()) as ExcelCheck;
    expect(body.steps).toEqual([{ step: 'sign-in', ok: false, detail: 'Google sign-in failed (400): invalid_grant: Invalid JWT Signature.' }]);
  });
});
