# Release checklist: first production deploy (Tue 1 Dec 2026, afternoon)

Run sheet for the first deploy of `skiing.maptiler.dev`: a fresh database, registration closed, Cloudflare Zero Trust
Access with company Google sign-in. Work top to bottom and tick each box. **Who** is either the *owner* or the
*Cloudflare/auth colleague* (shortened to *colleague*). Background and the reasons for each step:
[cloudflare-setup.md](cloudflare-setup.md).

This repository is public. Never paste real IDs, emails, names, keys or tokens into it, into a PR or into an Actions
log. Placeholders: `<sheet id>`, `<folder id>`, `<team>`, `<version id>`.

## 1. Before the deploy

### Cloudflare
- [ ] **Colleague:** the `maptiler.dev` zone is in the Cloudflare account the Worker will deploy to.
- [ ] **Colleague:** there is **no DNS record** for `skiing.maptiler.dev` (DNS → Records, search `skiing`). The deploy
  creates it with the custom domain and fails if one exists.
- [ ] **Colleague:** `npx wrangler login`, then `npx wrangler d1 create holiday-planner --location weur`. Hand the
  returned `database_id` to the owner.
- [ ] **Owner:** a pull request that puts the `database_id` into `wrangler.jsonc` (`d1_databases[0].database_id`).
  `npm run check` passes, merge it into `main`.
- [ ] **Colleague:** `npx wrangler r2 bucket create holiday-planner-backups --location weur` (private, no public access,
  no custom domain).

### Access
- [ ] **Colleague:** seat count. Zero Trust → Settings → Account: plan and seats in use, compared with the expected
  number of people (every person signing in takes a seat; the free plan stops at 50). Too few → stop and decide on the
  fallback (cloudflare-setup.md, section 6) before going on.
- [ ] **Colleague:** login method Google Workspace (or Google) for maptiler.com is set up and its *Test* works.
- [ ] **Colleague:** Access application, type *Self-hosted*, destination the whole host `skiing.maptiler.dev` (no path),
  login method only that Google provider.
- [ ] **Colleague:** policy *Allow*, include *Emails ending in* `@maptiler.com`. No bypass rules.
- [ ] **Colleague:** note the application's **AUD tag** and the **team domain** (`<team>.cloudflareaccess.com`) for the
  secrets below.

### Worker secrets (`npx wrangler secret put <NAME>`)
If wrangler asks to create the Worker because it does not exist yet, answer yes (it is a placeholder until the deploy).

> **Type Secret, never Text.** Every value under the Worker's *Settings → Variables and Secrets* that is not in
> `wrangler.jsonc` (`MANAGER_EMAILS`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `GOOGLE_*`) must be added with type
> **Secret**. `wrangler secret put` always does that; in the dashboard pick *Secret* in the type list. A **Text**
> variable used to be wiped by the next deploy: that is how `MANAGER_EMAILS` vanished once and nobody could open the
> organisers' door. `wrangler.jsonc` now has `"keep_vars": true`, but secrets are still the only right place for these
> values, and the **Deploy** workflow now stops before migrating or deploying if `MANAGER_EMAILS` is not a secret
> (and warns if `ACCESS_TEAM_DOMAIN` or `ACCESS_AUD` is missing).

- [ ] **Colleague:** `ACCESS_TEAM_DOMAIN` = `<team>.cloudflareaccess.com`
- [ ] **Colleague:** `ACCESS_AUD` = the AUD tag
- [ ] **Owner:** `MANAGER_EMAILS` = `<manager 1>@maptiler.com,<manager 2>@maptiler.com`
- [ ] **Owner (may wait until after the smoke tests, see section 3):** `GOOGLE_SHEET_ID` = `<sheet id>`,
  `GOOGLE_DRIVE_FOLDER_ID` = `<folder id>`, and
  `jq -c . <path to key>.json | npx wrangler secret put GOOGLE_SERVICE_ACCOUNT_KEY`; then delete the local key file.
- [ ] **Owner:** `npx wrangler secret list` shows the names above. `SESSION_SECRET`, `GOOGLE_CLIENT_ID` and
  `GOOGLE_CLIENT_SECRET` are **not** needed with Access; don't set them. (The D1 table `app_secrets` fills itself; there
  is nothing to set for it.)

### Google service account (for "Update my Excel")
- [ ] **Owner:** GCP project in the maptiler.com organisation with the **Google Sheets API** and **Google Drive API**
  enabled; a service account with a JSON key (no project roles needed).
- [ ] **Owner:** the trip's folder is on a **Shared Drive**; the service account's email is shared on it as **Content
  manager** and on the sheet as **Editor**. The sheet is a native Google Sheet, not an uploaded `.xlsx`.

### GitHub (Settings → Environments → `production`, or repository level)
- [ ] **Colleague:** Cloudflare API token from the template *Edit Cloudflare Workers* plus *Account → D1 → Edit*; account:
  MapTiler; zone: only `maptiler.dev`. **Owner:** store it as secret `CLOUDFLARE_API_TOKEN`.
- [ ] **Owner:** secret `CLOUDFLARE_ACCOUNT_ID`.
- [ ] **Owner:** variable `VITE_MAPTILER_KEY`: a MapTiler key restricted to the HTTP origin
  `https://skiing.maptiler.dev` (not the localhost key).

### Code
- [ ] **Owner:** `main` has `"AUTH_MODE": "access"` in `wrangler.jsonc`, the real `database_id`, and migrations
  `0000`–`0014` in `migrations/`. CI on the last merge is green.

## 2. Deploy
Deploy only through the GitHub **Deploy** workflow. Cloudflare's own Git integration (*Workers Builds*) also deploys
on every push to `main`, but it runs no D1 migrations and no secret check. The owner may want to turn its automatic
deploy off: Workers & Pages → `teambuilding-skiing` → Settings → Build (disconnect the repository, or turn off builds
for the production branch).
- [ ] **Owner:** GitHub → Actions → **Deploy** → *Run workflow*, branch **`main`**.
- [ ] **Owner:** *Check Worker secrets* passes: it lists the secret names (never values) and stops the run with
  "MANAGER_EMAILS missing" if the organiser list is not a secret. In that case nothing was migrated or deployed: add
  `MANAGER_EMAILS` = `<manager 1>@maptiler.com,<manager 2>@maptiler.com` as a **Secret** and run Deploy again. A
  warning about `ACCESS_TEAM_DOMAIN` or `ACCESS_AUD` means every API request will be refused until it is set.
- [ ] **Owner:** the run is green. In the log: *Apply D1 migrations* lists `0000_init.sql` to `0014_meal_shopping_text.sql`,
  applied in that order to the empty database (all additive); *Deploy Worker* shows the custom domain `skiing.maptiler.dev` and the two
  cron triggers (`0 3 * * 1`, `0 * * * *`).
  - If the custom domain fails with a permission error: **colleague** adds *Zone → DNS → Edit* for `maptiler.dev` to
    the token, **owner** re-runs the workflow (migrations already applied are skipped).
- [ ] **Colleague:** Workers & Pages → `holiday-planner` → Settings → Domains & Routes shows only
  `skiing.maptiler.dev` (no `workers.dev`, no preview URLs).

## 3. Smoke tests on production
Use a private browser window for each person, so the Access sessions don't mix.
- [ ] **Owner:** `https://skiing.maptiler.dev/api/health` in a browser: Access asks to sign in, then `{"ok":true}`.
  (`curl -sI https://skiing.maptiler.dev/api/health` without a sign-in answers with a redirect to
  `<team>.cloudflareaccess.com`: Access is in front.)
- [ ] **Colleague (or any non-manager):** sign in through Access as an **attendee**: the app opens signed in (no login
  page of its own) on the **crossroads** ("Where to?").
  - The **Registration** door leads to the questionnaire, which says registration is not open and cannot be answered
    yet.
  - The **"MY TRIP"** sign is shown; the window under it stays shut (not a link) until the person has registered.
  - The **Organisers** door is locked: padlock and bar, greyed out ("Only for the organisers").
  - `https://skiing.maptiler.dev/api/manager/overview` answers `{"error":"forbidden"}`.
- [ ] **Owner:** sign in through Access as a **manager**: the crossroads again; the **Organisers** door is open, with a
  white hall behind it, and leads to the manager pages.
  - The top bar has no *Event manager* link any more.
  - The manager menu has **Exit**, a dark button: it fades back to the house (the crossroads).
- [ ] **Owner:** the trip was created on the first request (manager Overview shows the trip, rooms, vans and meals from
  the template). Registration follows the template dates: **Opens soon**, opens **3 Dec 09:00**, closes
  **24 Dec 23:59**.
- [ ] **Owner, right after the deploy:** Overview → **Close now**. The status shows **Closed** ("Closed now, whatever the
  dates say"), so registration cannot open by itself on 3 Dec before the manager decides. (There is no "Follow dates"
  button: pressing Close now again would return to the dates, so don't press it twice.) If the deploy happens after
  3 Dec 09:00, registration is already open when the first person arrives, so press Close now straight away if it
  should not be open yet.
- [ ] **Owner:** Employees → import the invite list from the local `.xlsx` (it stays on the owner's machine, never in
  git). The file has the columns **Name, Surname, Nickname, Email**. The preview says **"Rows ready to import: 78"**
  and lists no left-out rows; after *Import*, the list shows each person's nickname in bold before the name.
- [ ] **Owner:** Kitchen: the help and cleaning places per meal are **view only** ("taken / places", from the
  template); there is no way to edit them.
- [ ] **Owner:** Shopping: the page loads and *What the chefs provided* lists the meals, on a fresh deploy each with
  "no chef yet". A meal gets its **free-text** shopping field (no item rows) only once its chef has given a recipe, so a
  fresh trip shows "No chef has given a recipe yet" and no field.
- [ ] **Owner:** Accommodation: a manager can place a person in a normal room; a **ladies-only** room cannot be changed
  by the manager (its beds are the ladies' own). In the questionnaire's sleeping step the question
  **"Do you want to be in a ladies-only room?"** is shown.
- [ ] **Owner:** `https://skiing.maptiler.dev/api/manager/excel/preview` (manager only; an attendee gets
  `{"error":"forbidden"}`) returns the workbook as JSON: the tabs Attendees, Rooms, Transport, Kitchen, Shopping, Gear,
  with the meals' shopping text on the Shopping tab. It needs no Google secrets.
- [ ] **Owner:** "Update my Excel" (manager menu) shows **"Not set up yet"** while the three Google secrets are missing.
- [ ] **Owner:** set the three Google secrets now if not done (section 1), reload, press **Update my Excel** once:
  - the trip's Google Sheet has the tabs Attendees, Rooms, Transport, Kitchen, Shopping (the meals' shopping text),
    Gear;
  - the Drive folder has a **"version history"** subfolder (it holds a copy when the sheet had content before; copies
    older than 48 hours go to the trash);
  - a second press right away says nothing has changed (or asks to wait a minute).
- [ ] **Owner (optional, real data):** managers can register while registration is closed. If the owner registers
  for the trip now: after *Submit* the app goes straight to the **crossroads**, whose plaque reads **"See you in Scuol! /
  Registered"**. The ground-floor **window** now has its "My trip" plate and its shutters swing open; it leads to
  **My trip**. If the owner travels from or near Brno, My trip shows the **Brno office stop** on the route (nothing to
  configure). Otherwise check this after registration opens.
- [ ] **Owner:** **Sign out**: the browser lands on `https://skiing.maptiler.dev/cdn-cgi/access/logout`; opening the app
  again asks to sign in through Access.
- [ ] **Colleague:** Workers → `holiday-planner` → Observability / Logs: no errors, in particular no
  `AUTH_MODE=access needs the ACCESS_TEAM_DOMAIN and ACCESS_AUD secrets`.

## 4. Backups
- [ ] **Owner:** first backup by hand, kept **outside the repository**:
  `npx wrangler d1 export holiday-planner --remote --output=<path outside the repo>/holiday-planner-2026-12-01.sql`.
  (The weekly R2 snapshot cannot be started by hand; this dump is the on-demand backup.)
- [ ] **Owner:** know the restore commands:
  - D1 Time Travel, any minute of the last 7 days (Workers Free) or 30 days (Workers Paid):
    `npx wrangler d1 time-travel info holiday-planner --timestamp=<ISO time>`, then
    `npx wrangler d1 time-travel restore holiday-planner --timestamp=<ISO time>`. It prints a bookmark to undo the
    restore (`--bookmark=<bookmark>`).
  - Weekly R2 snapshot: Monday 03:00 UTC, `holiday-planner-backups/snapshots/<date>.json`. After Mon 7 Dec, check that
    the first one exists (R2 → bucket → `snapshots/`). Download:
    `npx wrangler r2 object get holiday-planner-backups/snapshots/<date>.json --remote --file=<path outside the repo>`.
    It is restored by hand; Time Travel and the SQL dump come first.

## 5. Rollback (only if something is wrong)
- [ ] **Owner:** `npx wrangler deployments list`, then `npx wrangler rollback <version id>` (or no ID for the previous
  version). This brings back the earlier code and app only.
- The database is **not** rolled back. Migrations are additive, so older code runs on the newer schema; never undo a
  migration by hand. For bad data use Time Travel (section 4).
- On the first deploy there is nothing to roll back to. If it is broken: **colleague** keeps the Access application in
  place (nobody outside the company gets in), **owner** fixes forward with a PR and runs Deploy again.

## 6. After
- [ ] **Owner:** report the result to HQ (what passed, anything skipped).
- [ ] **Manager (Wave 3, after the redeploy):** opens registration from the Overview: **Open now** opens it at once;
  pressing **Close now** again instead returns to the dates (opens 3 Dec 09:00, closes 24 Dec 23:59; if 3 Dec has
  passed, that means open).
