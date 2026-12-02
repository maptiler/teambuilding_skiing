// Holiday Planner Worker: JSON API under API_BASE_PATH (/api/*); every other path is the React app served by
// Workers Static Assets (see wrangler.jsonc).
import { Hono } from 'hono';
import { API_BASE_PATH } from '../shared/constants';
import { secureHeaders } from 'hono/secure-headers';
import { getDb } from './db/client';
import type { AppEnv, Bindings } from './env';
import { requireCsrfHeader, requireManager, requireUser } from './auth/middleware';
import { attendee } from './routes/attendee';
import { auth } from './routes/auth';
import { manager } from './routes/manager';
import { backupToR2 } from './services/backup';
import { excelConfig, syncExcel } from './services/excel';

const app = new Hono<AppEnv>().basePath(API_BASE_PATH);

app.use('*', secureHeaders());
app.use('*', async (c, next) => {
  c.set('db', getDb(c.env.DB));
  await next();
  c.header('cache-control', 'no-store');
});
app.onError((err, c) => {
  // Workers Logs shows only the stack of a logged Error, so the message (and a D1 error's cause) go first as text.
  const cause = err.cause instanceof Error ? ` (cause: ${err.cause.message})` : '';
  console.error(`${c.req.method} ${new URL(c.req.url).pathname}: ${err.name}: ${err.message}${cause}`, err.stack);
  return c.json({ error: 'internal error' }, 500);
});

app.get('/health', (c) => c.json({ ok: true }));
app.route('/auth', auth);

const api = new Hono<AppEnv>();
api.use('*', requireUser, requireCsrfHeader);
api.route('/', attendee);
api.use('/manager/*', requireManager);
api.route('/manager', manager);
app.route('/', api);

app.notFound((c) => c.json({ error: 'not found' }, 404));

/** Cron triggers (wrangler.jsonc): the weekly backup, and "Update my Excel" every hour. */
export const BACKUP_CRON = '0 3 * * 1';
export const EXCEL_CRON = '0 * * * *';

/** What a cron trigger runs. The hourly Excel run does nothing while its secrets are missing. */
export async function runScheduled(cron: string, env: Bindings): Promise<void> {
  if (cron === BACKUP_CRON) {
    console.log('backup written', await backupToR2(env));
  } else if (cron === EXCEL_CRON) {
    if (!excelConfig(env)) return;
    console.log('excel sync', await syncExcel(env, getDb(env.DB)));
  }
}

export default {
  fetch: app.fetch,
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runScheduled(event.cron, env));
  },
} satisfies ExportedHandler<Bindings>;

export { app };
