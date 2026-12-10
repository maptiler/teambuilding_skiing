# One-time setup

Production runs on one host, `skiing.maptiler.dev` (a Worker custom domain in the `maptiler.dev` zone), behind
**Cloudflare Zero Trust Access** with company Google sign-in (`AUTH_MODE=access` in `wrangler.jsonc`). Our own Google
OAuth flow (`AUTH_MODE=google`) is the documented fallback (section 6). The ordered run sheet for the first deploy is
[release-checklist.md](release-checklist.md); this page explains each piece.

Needs: someone with access to MapTiler's Cloudflare account (the one holding the `maptiler.dev` zone) and its Zero Trust
organisation, a GCP project inside the maptiler.com organisation (for the "Update my Excel" service account), a MapTiler
Cloud account, and admin rights on the GitHub repository.

Never put real IDs, emails or keys into this repository (it is public). Placeholders below look like `<sheet id>`.

## 1. Cloudflare resources
1. `npx wrangler login` (account with the maptiler.dev zone).
2. **No DNS record** may exist for `skiing.maptiler.dev`: the first deploy creates the custom domain, its DNS record and
   its certificate, and fails if the host already has a record.
3. Database: `npx wrangler d1 create holiday-planner --location weur`. Put the returned `database_id` into
   `wrangler.jsonc` (`d1_databases[0].database_id`) through a pull request; the ID is not a secret. D1 Time Travel is
   always on (see section 8).
4. Backups bucket: `npx wrangler r2 bucket create holiday-planner-backups --location weur` (private; R2 must be enabled on
   the account). Never make it public.

## 2. Cloudflare Zero Trust Access (main sign-in)
Access signs people in with their company Google account before any request reaches the Worker. The Worker then checks
the `Cf-Access-Jwt-Assertion` header on every API request (RS256 signature against
`https://<team domain>/cdn-cgi/access/certs`, audience = the application's AUD tag, issuer = the team domain, expiry) and
that the email ends in `@maptiler.com`. Managers come from `MANAGER_EMAILS`; everyone else is an attendee.

1. **Seats.** Every person who signs in through Access takes a Zero Trust seat (the free plan stops at 50 users). Check
   the plan and current seat usage in Zero Trust → Settings → Account before the deploy, against the expected head count
   plus a margin. Not enough seats → use the fallback in section 6.
2. **Identity provider.** Zero Trust → Settings → Authentication → Login methods: Google Workspace (or Google) for the
   maptiler.com domain. Use *Test* to check it signs in.
3. **Application.** Zero Trust → Access → Applications → *Add an application* → *Self-hosted*:
   - destination: the whole host `skiing.maptiler.dev` (no path), so the app, `/api/*` and `/cdn-cgi/access/logout`
     are all covered;
   - login methods: only the Google identity provider from step 2 (turn on instant auth if there is only one);
   - session duration: e.g. 24 hours.
4. **Policy.** Action *Allow*, include *Emails ending in* `@maptiler.com`. No other include rules, no bypass rules.
5. Copy the application's **Application Audience (AUD) Tag** (application → Overview / Basic information) and the
   **team domain** (Zero Trust → Settings → Custom pages / Team domain, of the form `<team>.cloudflareaccess.com`).
   They go into the `ACCESS_AUD` and `ACCESS_TEAM_DOMAIN` secrets (section 3).

Sign-out: the app calls `/api/auth/logout`, then sends the browser to `/cdn-cgi/access/logout`, which ends the Access
session for this application. The app has no login page of its own in production.

Because Access covers the whole host, `/api/health` also needs a sign-in. Without one (e.g. `curl`) the answer is a
redirect to the Access login page, which shows Access is in front. Cron triggers run inside Cloudflare and are not
affected.

## 3. Worker secrets
Set each with `npx wrangler secret put <NAME>` (it prompts for the value; nothing is echoed or stored in the repo). If the
Worker does not exist yet, wrangler offers to create it: answer yes; it is an empty placeholder until the first deploy.
Each `secret put` on a deployed Worker goes live at once.

**Type Secret, never Text.** Every value in the Worker's *Settings → Variables and Secrets* that is not in
`wrangler.jsonc` (`MANAGER_EMAILS`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `GOOGLE_*`) must have type **Secret**.
`wrangler secret put` always creates a secret; when adding one in the dashboard, pick *Secret* in the type list, not
*Text*. A Text variable used to be wiped by the next `wrangler deploy`, because the `vars` in `wrangler.jsonc` replaced
all plain-text variables: that is how `MANAGER_EMAILS` once vanished and nobody could open the organisers' door.
`wrangler.jsonc` now sets `"keep_vars": true`, so dashboard Text variables survive a deploy, but these values still go
in Secrets only. The **Deploy** workflow now stops before migrating or deploying if `MANAGER_EMAILS` is not among the
Worker's secrets, and warns if `ACCESS_TEAM_DOMAIN` or `ACCESS_AUD` is missing (section 7).

| Secret | Needed | Value |
|---|---|---|
| `ACCESS_TEAM_DOMAIN` | **yes** (access mode) | `<team>.cloudflareaccess.com` (with or without `https://`) |
| `ACCESS_AUD` | **yes** (access mode) | the Access application's AUD tag |
| `MANAGER_EMAILS` | **yes** | comma-separated manager emails, e.g. `<manager 1>@maptiler.com,<manager 2>@maptiler.com` |
| `GOOGLE_SHEET_ID` | for "Update my Excel" | `<sheet id>` from `docs.google.com/spreadsheets/d/<sheet id>/edit` |
| `GOOGLE_DRIVE_FOLDER_ID` | for "Update my Excel" | `<folder id>` from `drive.google.com/drive/folders/<folder id>` |
| `GOOGLE_SERVICE_ACCOUNT_KEY` | for "Update my Excel" | the service account's whole JSON key file (section 4) |

- With `ACCESS_TEAM_DOMAIN` or `ACCESS_AUD` missing, every API request is refused (401, logged). It fails closed.
- Without `MANAGER_EMAILS` nobody is a manager.
- "Update my Excel" needs all three Google secrets. Until then the hourly cron does nothing and the button shows
  "Not set up yet".
- The D1 table `app_secrets` (migration `0012`) is not a Worker secret: the Worker generates the key it holds on first
  use (it keeps person ids stable). Nothing to set; it is in the backups like every other table.
- **Not needed in access mode:** `SESSION_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` (only the fallback in
  section 6 uses them) and `DEV_USER_EMAIL` (local only). Don't set them in production.

The service account key is a multi-line JSON file; pipe it in rather than pasting:
```bash
jq -c . <path to key>.json | npx wrangler secret put GOOGLE_SERVICE_ACCOUNT_KEY
```
Then delete the local key file (a new key can be created any time). List what is set with `npx wrangler secret list`
(names only).

Non-secret settings live in `wrangler.jsonc` `vars`: `AUTH_MODE` (`access`), `ALLOWED_EMAIL_DOMAIN` (`maptiler.com`),
`PUBLIC_BASE_URL` (`https://skiing.maptiler.dev`). Local development overrides them in `.dev.vars` (`AUTH_MODE=dev`,
see `.dev.vars.example`) and the tests in `vitest.config.ts`.

## 4. Google service account ("Update my Excel")
The Worker writes the managers' workbook into the trip's Google Sheet through the Sheets API and keeps 48 hours of copies
in a "version history" subfolder through the Drive API, as a service account.

1. GCP console, a project inside the maptiler.com organisation → *APIs & Services* → *Library*: enable the
   **Google Sheets API** and the **Google Drive API**.
2. *IAM & Admin* → *Service accounts* → *Create*: name e.g. `holiday-planner-excel`; no project roles are needed.
3. The service account → *Keys* → *Add key* → *JSON*. If key creation is blocked by the organisation policy
   `iam.disableServiceAccountKeyCreation`, a Google Cloud org admin has to allow it for this project.
4. The trip's folder must be on a **Shared Drive** (a service account has no storage of its own, so it cannot own the
   copies in My Drive). Share the folder with the service account's email
   (`<name>@<project>.iam.gserviceaccount.com`) as **Content manager**, and the sheet as **Editor** (it inherits from the
   folder if it lives inside it).
5. The sheet must be a native Google Sheet, not an uploaded `.xlsx` file.
6. Set `GOOGLE_SHEET_ID`, `GOOGLE_DRIVE_FOLDER_ID` and `GOOGLE_SERVICE_ACCOUNT_KEY` (section 3).

Before the service account exists, a manager can see what would be written: `GET /api/manager/excel/preview` returns
the workbook's tabs as JSON (manager only, no Google calls). The Shopping tab holds each meal's free-text shopping list.

## 5. MapTiler key
Create a key in MapTiler Cloud restricted to the HTTP origin `https://skiing.maptiler.dev`, and a separate key for
`http://localhost:5173`. It is public by nature (it ships in the JS), so keep the origin restriction.
Local: `VITE_MAPTILER_KEY` in `.env.local`. Production: the GitHub variable `VITE_MAPTILER_KEY` (section 7); it is built
into the app, so changing it needs a new deploy.

## 6. Fallback: Google sign-in (AUTH_MODE = google)
Use this only if Access cannot be used (e.g. not enough Zero Trust seats). The Worker runs its own OpenID Connect flow
(`/api/auth/login` → Google → `/api/auth/callback`) and keeps a signed 14-day session cookie.
1. Google Cloud console, project inside the maptiler.com organisation → *APIs & Services* → *OAuth consent screen*: type
   **Internal** (only maptiler.com accounts can authorise; no Google review needed).
2. *Credentials* → *Create OAuth client ID* → *Web application*:
   - Authorised JavaScript origin: `https://skiing.maptiler.dev`
   - Authorised redirect URI: `https://skiing.maptiler.dev/api/auth/callback`
3. Secrets: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `SESSION_SECRET` (random, 32+ characters, e.g.
   `openssl rand -base64 48`). `MANAGER_EMAILS` and the Excel secrets stay as they are; `ACCESS_*` are then unused.
4. Set `"AUTH_MODE": "google"` in `wrangler.jsonc` through a pull request, run `npm run cf-typegen`, merge, deploy.
5. Remove the Access application for the host (otherwise people sign in twice).

## 7. GitHub Actions
Settings → Environments → `production` (created on the first run if missing) or repository level:
- Secret `CLOUDFLARE_API_TOKEN`: a Cloudflare API token from the template *Edit Cloudflare Workers*, plus **Account → D1 →
  Edit**; account resources: the MapTiler account; zone resources: only the `maptiler.dev` zone (the custom domain needs
  *Workers Routes: Edit* on it, which the template includes). If the first deploy fails creating the custom domain with
  a permission error, add *Zone → DNS → Edit* for `maptiler.dev`.
- Secret `CLOUDFLARE_ACCOUNT_ID`: the account ID (dashboard → Workers & Pages → right-hand column).
- Variable `VITE_MAPTILER_KEY`: the production MapTiler key (section 5).

Merges to `main` are checked by CI. Production deploys run only when someone starts the **Deploy** workflow by hand
(Actions → Deploy → Run workflow, branch `main`). It runs `npm run check` (which also builds the app), then checks the
Worker's secrets (`wrangler secret list`, names only, never values): it **stops** with "MANAGER_EMAILS missing" if
`MANAGER_EMAILS` is not a secret, and prints a warning if `ACCESS_TEAM_DOMAIN` or `ACCESS_AUD` is missing. The Google
secrets are optional and not checked. Next it applies the D1 migrations that are not yet applied, in file order
(`wrangler d1 migrations apply teambuilding-skiing --remote`; on a fresh database that is `0000` to the latest), then
`wrangler deploy`. As an extra guard, add required reviewers to the `production` environment (a repository setting).
Action logs are public: never print data in them.

Worker secrets are not part of the workflow: they are set once with `wrangler secret put` and survive deploys.
Plain-text dashboard variables survive too, thanks to `"keep_vars": true` in `wrangler.jsonc`, but values not in that
file belong in Secrets (section 3).

**Cloudflare Workers Builds.** If the Worker is connected to the repository through Cloudflare's Git integration
(*Workers Builds*), Cloudflare also deploys on every push to `main`, without running the D1 migrations or the secret
check. New code could then go live before its migrations. The owner may want to turn that automatic deploy off
(Workers & Pages → `teambuilding-skiing` → Settings → Build: disconnect the repository, or turn off builds for the
production branch), so production is deployed only through the GitHub **Deploy** workflow.

## 8. Backups, restore and rollback
- **D1 Time Travel** (point in time, always on): 7 days on Workers Free, 30 days on Workers Paid.
  ```bash
  npx wrangler d1 time-travel info holiday-planner --timestamp=<ISO time>
  npx wrangler d1 time-travel restore holiday-planner --timestamp=<ISO time>
  ```
  `restore` prints a bookmark for the state before the restore, so it can be undone with `--bookmark=<bookmark>`.
- **Weekly R2 snapshot**: the cron `0 3 * * 1` (Monday 03:00 UTC) writes `snapshots/<date>.json` (all tables) into the
  private bucket `holiday-planner-backups`. Download one with
  `npx wrangler r2 object get holiday-planner-backups/snapshots/<date>.json --remote --file=<path outside the repo>`.
  There is no import tool for it: it is a last resort, restored by hand.
- **Backup on demand**: the cron cannot be started by hand. Take a full SQL dump instead and keep it outside the repo:
  `npx wrangler d1 export holiday-planner --remote --output=<path outside the repo>/holiday-planner-<date>.sql`.
- **Code rollback**: `npx wrangler deployments list`, then `npx wrangler rollback [<version id>]`. This brings back the
  earlier code and app; it does not touch the database. Migrations are additive, so older code keeps working on the
  newer schema; never undo a migration by hand.
