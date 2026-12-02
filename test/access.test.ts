import { env } from 'cloudflare:workers';
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWTPayload } from 'jose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { API_BASE_PATH } from '../shared/constants';
import { accessIssuer } from '../worker/auth/access';
import { app } from '../worker/index';

// A made-up Access team and application; the keys are generated here, so nothing real is involved.
const TEAM = 'example-team.cloudflareaccess.com';
const ISSUER = `https://${TEAM}`;
const AUD = 'test-access-application-aud-tag';
const KID = 'test-key-1';
const MANAGER = 'manager@maptiler.com'; // in MANAGER_EMAILS (vitest.config.ts)

let signingKey: CryptoKey;
let otherKey: CryptoKey;
const certRequests: string[] = [];

beforeAll(async () => {
  const pair = await generateKeyPair('RS256', { extractable: true });
  signingKey = pair.privateKey;
  otherKey = (await generateKeyPair('RS256')).privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: KID, alg: 'RS256', use: 'sig' };
  // The team's certs endpoint, as Access publishes it; anything else is not reachable.
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new Request(input as RequestInfo).url;
    certRequests.push(url);
    return url === `${ISSUER}/cdn-cgi/access/certs` ? Response.json({ keys: [jwk], public_cert: { kid: KID } }) : new Response('not found', { status: 404 });
  });
});
afterAll(() => { vi.restoreAllMocks(); });

const token = (claims: JWTPayload = {}, o: { iss?: string; aud?: string; exp?: string | number; key?: CryptoKey; alg?: string } = {}) =>
  new SignJWT({ email: 'someone@maptiler.com', type: 'app', ...claims })
    .setProtectedHeader({ alg: o.alg ?? 'RS256', kid: KID })
    .setIssuer(o.iss ?? ISSUER)
    .setAudience(o.aud ?? AUD)
    .setIssuedAt()
    .setExpirationTime(o.exp ?? '10m')
    .sign(o.key ?? signingKey);

const accessEnv = (over: Record<string, string | undefined> = {}) => ({ ...env, AUTH_MODE: 'access', ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, ...over });
async function me(jwt?: string, over?: Record<string, string | undefined>) {
  const res = await app.request(`http://skiing.example.com${API_BASE_PATH}/me`, { headers: jwt ? { 'cf-access-jwt-assertion': jwt } : {} }, accessEnv(over));
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

describe('Cloudflare Access sign-in (AUTH_MODE=access)', () => {
  it('accepts a valid assertion: the email from the token, managers from MANAGER_EMAILS', async () => {
    const r = await me(await token({ email: 'Someone@MapTiler.com' }));
    expect(r).toMatchObject({ status: 200, json: { email: 'someone@maptiler.com', isManager: false, authMode: 'access' } });
    expect((await me(await token({ email: MANAGER }))).json).toMatchObject({ email: MANAGER, isManager: true });
    expect(certRequests).toContain(`${ISSUER}/cdn-cgi/access/certs`);
  });

  it('refuses a missing header with access_required (the app then offers to sign in again, not its own login page)', async () => {
    expect(await me()).toEqual({ status: 401, json: { error: 'access_required' } });
  });

  it('refuses a token for another Access application (wrong aud)', async () => {
    expect((await me(await token({}, { aud: 'some-other-app' }))).status).toBe(401);
  });

  it('refuses an expired token', async () => {
    expect((await me(await token({}, { exp: Math.floor(Date.now() / 1000) - 60 }))).status).toBe(401);
  });

  it('refuses a token from another team (wrong issuer)', async () => {
    expect((await me(await token({}, { iss: 'https://other-team.cloudflareaccess.com' }))).status).toBe(401);
  });

  it('refuses a token not signed with the team\'s key, and unsigned or HMAC tokens', async () => {
    expect((await me(await token({}, { key: otherKey }))).status).toBe(401);
    const [h, p] = (await token()).split('.');
    const none = `${btoa(JSON.stringify({ alg: 'none', kid: KID })).replace(/=+$/, '')}.${p}.`;
    expect((await me(none)).status).toBe(401);
    expect((await me(`${h}.${p}.c2lnbmF0dXJl`)).status).toBe(401);
    const hmac = await new SignJWT({ email: 'someone@maptiler.com' }).setProtectedHeader({ alg: 'HS256', kid: KID })
      .setIssuer(ISSUER).setAudience(AUD).setExpirationTime('10m').sign(new TextEncoder().encode('a-guessable-shared-secret-value-1234'));
    expect((await me(hmac)).status).toBe(401);
  });

  it('refuses accounts outside the company domain and tokens without an email', async () => {
    expect((await me(await token({ email: 'someone@example.com' }))).status).toBe(401);
    expect((await me(await token({ email: undefined }))).status).toBe(401);
  });

  it('refuses everyone while the team domain or AUD secret is missing', async () => {
    const jwt = await token();
    expect((await me(jwt, { ACCESS_AUD: undefined })).status).toBe(401);
    expect((await me(jwt, { ACCESS_TEAM_DOMAIN: undefined })).status).toBe(401);
  });

  it('refuses everyone (401, not 500) while the team domain is no host name, and says which secret', async () => {
    const jwt = await token();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const bad of ['   ', '"example-team.cloudflareaccess.com"', '<REPLACE_ME>', 'https://']) {
      expect((await me(jwt, { ACCESS_TEAM_DOMAIN: bad })).status).toBe(401);
    }
    expect(log).toHaveBeenCalledWith(expect.stringContaining('ACCESS_TEAM_DOMAIN'));
    log.mockRestore();
  });

  it('accepts the team domain written as a URL', async () => {
    expect(accessIssuer(`https://${TEAM}/`)).toBe(ISSUER);
    expect(accessIssuer(` ${TEAM} `)).toBe(ISSUER);
    expect((await me(await token(), { ACCESS_TEAM_DOMAIN: `https://${TEAM}/` })).status).toBe(200);
  });

  it('signs out through Access', async () => {
    const res = await app.request(`http://skiing.example.com${API_BASE_PATH}/auth/logout`, { method: 'POST', headers: { 'x-holiday-planner': '1' } }, accessEnv());
    expect(await res.json()).toEqual({ ok: true, accessLogout: '/cdn-cgi/access/logout' });
  });

  it('never uses the dev or Google sign-in in Access mode', async () => {
    const res = await app.request(`http://localhost${API_BASE_PATH}/me`, { headers: { cookie: `hp_dev_email=${MANAGER}` } }, accessEnv());
    expect(res.status).toBe(401);
    const login = await app.request(`http://skiing.example.com${API_BASE_PATH}/auth/login`, {}, accessEnv());
    expect(login.status).toBe(302);
    expect(login.headers.get('location')).toBe('/');
  });
});
