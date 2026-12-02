// Cloudflare Zero Trust Access in front of the whole host (AUTH_MODE=access). Access performs the Google sign-in and
// forwards every request with a signed assertion in the Cf-Access-Jwt-Assertion header; the Worker trusts nothing
// else. The assertion is checked here: RS256 signature against the team's published keys
// (https://<team>/cdn-cgi/access/certs), audience = the Access application's AUD tag, issuer = the team domain, and
// expiry. The email must then be in the company domain (managers come from MANAGER_EMAILS, in middleware.ts).
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { isAllowedEmail } from './identity';

/** Header Access adds to every request it lets through. */
export const ACCESS_JWT_HEADER = 'cf-access-jwt-assertion';
/** Where the browser signs out of Access (ends the Access session for this app). */
export const ACCESS_LOGOUT_PATH = '/cdn-cgi/access/logout';

/** The team domain as an issuer URL; accepts "team.cloudflareaccess.com" with or without https:// and a slash. */
export function accessIssuer(teamDomain: string): string {
  const host = teamDomain.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  return `https://${host}`;
}

const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

/** The signed-in person from an Access assertion, or null if it is missing or does not check out. */
export async function verifyAccessJwt(token: string | undefined, teamDomain: string, aud: string, domain: string) {
  if (!token) return null;
  const issuer = accessIssuer(teamDomain);
  let jwks = jwksCache.get(issuer);
  if (!jwks) {
    // A team domain that is no host name (blank, quoted, a placeholder) would throw here and answer 500 with a bare
    // stack; refuse everyone instead and say which secret is wrong (not its value).
    const base = URL.parse(issuer);
    if (!base?.hostname || base.pathname !== '/' || base.search || base.hash) {
      console.error('AUTH_MODE=access: the ACCESS_TEAM_DOMAIN secret is not a host name like <team>.cloudflareaccess.com');
      return null;
    }
    jwks = createRemoteJWKSet(new URL('/cdn-cgi/access/certs', base));
    jwksCache.set(issuer, jwks);
  }
  try {
    const { payload } = await jwtVerify(token, jwks, { issuer, audience: aud, algorithms: ['RS256'], requiredClaims: ['exp'] });
    const email = String(payload.email ?? '').toLowerCase();
    return isAllowedEmail(email, domain) ? { email, name: email } : null;
  } catch {
    return null;
  }
}
