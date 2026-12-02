// Google Sheets and Drive for "Update my Excel", called with a Google service account. The access token comes from a
// JWT signed in the Worker with Web Crypto (RS256, the account's private key); no Google SDK.

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';
const DRIVE = 'https://www.googleapis.com/drive/v3/files';
/** Sheets to write the values; Drive to copy the sheet into the version-history folder and remove old copies. */
export const GOOGLE_SCOPES = ['https://www.googleapis.com/auth/spreadsheets', 'https://www.googleapis.com/auth/drive'];
export const FOLDER_MIME = 'application/vnd.google-apps.folder';

/** The fields we use from a service account's JSON key (the whole file is the GOOGLE_SERVICE_ACCOUNT_KEY secret). */
export interface ServiceAccountKey { client_email: string; private_key: string; token_uri?: string }

export function parseServiceAccountKey(json: string | undefined): ServiceAccountKey | null {
  if (!json) return null;
  try {
    const k = JSON.parse(json) as Partial<ServiceAccountKey>;
    return typeof k.client_email === 'string' && typeof k.private_key === 'string' && k.private_key.includes('PRIVATE KEY')
      ? { client_email: k.client_email, private_key: k.private_key, token_uri: k.token_uri }
      : null;
  } catch {
    return null;
  }
}

/** Google API failure; the message never holds the key or the token, only Google's own reason when it sent one. */
export class GoogleError extends Error {
  constructor(public status: number, what: string, public reason = '') {
    super(`Google ${what} failed (${status})${reason ? `: ${reason}` : ''}`);
  }
}

/**
 * Google's reason for a failed call, e.g. "accessNotConfigured: Google Drive API has not been used in project … or it
 * is disabled". APIs answer `{ error: { errors: [{ reason }], status, message } }`, the token endpoint
 * `{ error, error_description }`. Empty when the body is not JSON.
 */
export async function googleReason(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: unknown; error_description?: unknown };
    const e = body?.error;
    let parts: unknown[];
    if (typeof e === 'string') parts = [e, body.error_description];
    else {
      const err = (e ?? {}) as { errors?: { reason?: unknown }[]; status?: unknown; message?: unknown };
      parts = [err.errors?.[0]?.reason ?? err.status, err.message];
    }
    return parts.filter((x) => typeof x === 'string' && x).join(': ').replace(/\s+/g, ' ').slice(0, 300);
  } catch {
    return '';
  }
}

const b64url = (data: ArrayBuffer | Uint8Array | string) => {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

function pemToDer(pem: string): ArrayBuffer {
  const body = pem.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '').replace(/\s+/g, '');
  const raw = atob(body);
  const der = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) der[i] = raw.charCodeAt(i);
  return der.buffer;
}

/** The signed assertion a service account exchanges for an access token (valid one hour). */
export async function serviceAccountJwt(key: ServiceAccountKey, scopes: string[], now = new Date()): Promise<string> {
  const iat = Math.floor(now.getTime() / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64url(JSON.stringify({ iss: key.client_email, scope: scopes.join(' '), aud: key.token_uri || TOKEN_URL, iat, exp: iat + 3600 }));
  const signingKey = await crypto.subtle.importKey('pkcs8', pemToDer(key.private_key), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', signingKey, new TextEncoder().encode(`${header}.${claims}`));
  return `${header}.${claims}.${b64url(signature)}`;
}

export async function googleAccessToken(key: ServiceAccountKey, scopes = GOOGLE_SCOPES, now = new Date()): Promise<string> {
  const res = await fetch(key.token_uri || TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: await serviceAccountJwt(key, scopes, now) }),
  });
  if (!res.ok) throw new GoogleError(res.status, 'sign-in', await googleReason(res));
  const body = (await res.json()) as { access_token?: string };
  if (!body.access_token) throw new GoogleError(res.status, 'sign-in');
  return body.access_token;
}

export interface DriveFileInfo {
  id: string; name: string; mimeType: string; driveId?: string;
  capabilities?: { canEdit?: boolean; canCopy?: boolean; canAddChildren?: boolean; canListChildren?: boolean };
}

/** Thin JSON client for the calls below. Shared drives need supportsAllDrives on every Drive call. */
export class Google {
  constructor(private token: string) {}

  private async call<T>(what: string, method: string, url: string, body?: unknown): Promise<T> {
    const res = await fetch(url, {
      method,
      headers: { authorization: `Bearer ${this.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw new GoogleError(res.status, what, await googleReason(res));
    return (res.status === 204 ? {} : await res.json()) as T;
  }

  /** Titles of the sheet's tabs. */
  async tabTitles(sheetId: string): Promise<string[]> {
    const r = await this.call<{ sheets?: { properties: { title: string } }[] }>('reading the sheet', 'GET', `${SHEETS}/${encodeURIComponent(sheetId)}?fields=sheets.properties.title`);
    return (r.sheets ?? []).map((s) => s.properties.title);
  }

  async addTabs(sheetId: string, titles: string[]) {
    if (!titles.length) return;
    await this.call('adding tabs', 'POST', `${SHEETS}/${encodeURIComponent(sheetId)}:batchUpdate`, { requests: titles.map((title) => ({ addSheet: { properties: { title } } })) });
  }

  /** Replaces the values of these tabs (cleared first, so removed rows disappear). RAW: nothing typed is run as a formula. */
  async writeTabs(sheetId: string, tabs: { title: string; rows: (string | number)[][] }[]) {
    const range = (title: string) => `'${title.replace(/'/g, "''")}'`;
    await this.call('clearing tabs', 'POST', `${SHEETS}/${encodeURIComponent(sheetId)}/values:batchClear`, { ranges: tabs.map((t) => range(t.title)) });
    await this.call('writing tabs', 'POST', `${SHEETS}/${encodeURIComponent(sheetId)}/values:batchUpdate`, {
      valueInputOption: 'RAW',
      data: tabs.map((t) => ({ range: `${range(t.title)}!A1`, majorDimension: 'ROWS', values: t.rows })),
    });
  }

  /** Files directly in a folder matching a Drive query (`extra`), not in the trash. */
  async listFiles(folderId: string, extra = ''): Promise<{ id: string; name: string; createdTime: string }[]> {
    const q = `'${folderId.replace(/'/g, "\\'")}' in parents and trashed = false${extra ? ` and ${extra}` : ''}`;
    const params = new URLSearchParams({ q, fields: 'files(id,name,createdTime)', pageSize: '200', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true', corpora: 'allDrives' });
    const r = await this.call<{ files?: { id: string; name: string; createdTime: string }[] }>('listing files', 'GET', `${DRIVE}?${params}`);
    return r.files ?? [];
  }

  /** A file's or folder's name, type, shared drive and what the service account may do with it. */
  async fileInfo(fileId: string): Promise<DriveFileInfo> {
    const fields = 'id,name,mimeType,driveId,capabilities(canEdit,canCopy,canAddChildren,canListChildren)';
    return this.call<DriveFileInfo>('reading file info', 'GET', `${DRIVE}/${encodeURIComponent(fileId)}?supportsAllDrives=true&fields=${fields}`);
  }

  async createFolder(parentId: string, name: string): Promise<string> {
    const r = await this.call<{ id: string }>('creating a folder', 'POST', `${DRIVE}?supportsAllDrives=true&fields=id`, { name, mimeType: FOLDER_MIME, parents: [parentId] });
    return r.id;
  }

  async copyFile(fileId: string, folderId: string, name: string): Promise<string> {
    const r = await this.call<{ id: string }>('copying the sheet', 'POST', `${DRIVE}/${encodeURIComponent(fileId)}/copy?supportsAllDrives=true&fields=id`, { name, parents: [folderId] });
    return r.id;
  }

  /** Moves a file to the Drive trash (Drive empties it after 30 days). */
  async trashFile(fileId: string) {
    await this.call('removing an old copy', 'PATCH', `${DRIVE}/${encodeURIComponent(fileId)}?supportsAllDrives=true&fields=id`, { trashed: true });
  }
}
