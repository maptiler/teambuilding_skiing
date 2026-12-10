# Orchestration: how the work is split across Claude Code sessions

The app is finished by several Claude Code sessions working in parallel. One of them, **HQ**, plans and reviews; the
others (workstreams) build. The owner talks mostly to HQ. This file is HQ's standing instructions and every
workstream's ground rules. It describes process only: no names, emails, links to private documents or IDs.

## Roles

| Session | Does | Does not |
|---|---|---|
| **HQ** | Turns the owner's instructions into briefs, starts workstream sessions, answers their questions, reviews their branches, keeps this file and `docs/roadmap.md` current | Write app code itself |
| **Application** | Features in `src/pages`, `src/api`, `src/lib`, `worker/`, `shared/`, `migrations/`, `seed/`, all i18n strings | Change the palette or ornaments |
| **Design** | Theme, buttons, layout, sgraffito scenes, vehicle drawings; mockups for approval | Wire screens into routes or the API |
| **QA** | Tests in `test/`, `npm run check`, browser runs as attendee and as manager; reports findings to HQ | Fix product code (it reports instead) |
| **Release** | Deploy checklist, secrets and bindings list, migrations, smoke tests on production | Deploy without the owner's yes |
| **Presentation** | The deck, kept outside git in the main checkout | Touch the repo |

## File ownership

| Area | Owner |
|---|---|
| `src/theme/`, `src/components/sgraffito/`, `src/pages/manager/VehicleArt.tsx`, `docs/design.md` | Design |
| `src/i18n/en.ts` | Application (Design hands over the strings it needs) |
| Everything else in `src/`, `worker/`, `shared/`, `migrations/`, `seed/` | Application |
| `test/` | QA (Application adds tests for its own features too) |
| `wrangler.jsonc`, `docs/cloudflare-setup.md` | Release (Application may change routes and bindings, in coordination) |

If a job needs a file owned by another workstream, HQ sequences the two jobs; two sessions never edit the same file at
the same time.

## How work flows

1. Each workstream session runs in **its own git worktree**, on a branch cut from `main`.
2. One job = one branch = one pull request into `main`. `npm run check` passes before the PR is opened.
3. HQ reviews the diff (not only the session's report) and asks the owner. **The owner approves every merge.**
4. **The owner approves every production deploy.**
5. Design shows a mockup (an artifact or a screenshot) and gets the owner's approval before Application builds the
   screen.
6. QA findings go to HQ, which turns them into jobs for the owning workstream.
7. The rules in `CLAUDE.md` apply to every session (no personal data in the repo, English UI strings through i18n, theme
   tokens only, D1 limits, additive migrations).

Kept outside git, in the main checkout only: the presentation, reference images of vehicles, the invite list
(`.xlsx`). Third-party images are references only; the app draws its own.

## Plan (CW48–CW50, 2026)

**Wave 0 (Sat 28 Nov).** Commit the questionnaire work, PR into `main`, start HQ.

**Wave 1, design and product (Sat 28 Nov – Tue 1 Dec, noon)**
- Application first: serve the app from the root path (`/`) instead of `/holiday`, from one shared constant (router
  basename, assets base path, API base path, cookies, sign-in redirect, `PUBLIC_BASE_URL`). Home:
  `skiing.maptiler.dev`. The old address is dropped.
- Design: buttons with the size and proportions of the primary buttons on maptiler.com, in the Engadin palette; layout
  pass; the crossroads scene in the house style of the presentation (an outro was built, then dropped by the owner);
  vehicle drawings.
- Application: kitchen step cannot be finished without one cooking and one cleaning shift (UI and API); chef recipe
  input; crossroads wired in; "Update my Excel" built but off until its secrets exist.
- QA: tests for the above; pre-production run.

**Wave 2, auth and deploy (Tue 1 Dec, afternoon, with a colleague)**
- Cloudflare Zero Trust Access in front of the app, sign-in with company Google accounts (`AUTH_MODE=access`).
- Google service account with access to the trip's Shared Drive folder.
- First deploy with registration closed, then production tests. Fresh database: create the trip, import the invite
  list through the Employees page.

**Wave 3 (Thu 3 – Fri 4 Dec).** Redeploy with the remaining product work; the manager opens registration.

**Wave 4 (CW50).** Drive sync on; chef step 2.

## Product decisions

- **Crossroads** after sign-in, on every visit, and from the header brand on every page: the main door, signed
  "Registration", always leads to the questionnaire; the side door, signed "Organisers", leads to the manager pages.
  Attendees see the side door locked and greyed out. Once registered, the ground-floor window carries a "My trip"
  plate, its shutters open on hover, and it leads to My Trip. The server decides access (`MANAGER_EMAILS`), never the
  door.
- **No outro**: after submitting, the person lands on the crossroads, whose plaque reads "See you in Scuol! /
  Registered". (`OutroScene` exists but is unused.)
- **Nicknames**: the employee list (Name, Surname, Nickname, Email) is imported on the Employees page; the app shows
  only nicknames everywhere. Emails appear only on the Employees page. Attendees never receive colleagues' emails
  (opaque person ids). Roommate and ride wishes are drop-downs of everyone invited.
- The app's own login page is not shown in production (Access shows its own); no design work on it.
- **Vehicles**: two passenger vans with 2 + 3 + 3 seats; one cargo van with 2 + 3 seats and a large cargo area (a
  new vehicle type); every car 2 + 2.
- **Kitchen**: everyone going takes one cooking and one cleaning shift. The template has enough places for every bed
  (56 / 56 for 51 beds); places are view-only for managers.
- **Chefs**: step 1, during registration, the chef gives the dish a name and adds a recipe link or types the recipe
  (servings optional). A chef cannot submit without a recipe. Menu and recipe are one thing. Step 2, after
  registration closes, the manager works from Shopping, which lists per meal the chef, what the chef submitted and the
  head count, and agrees amounts with each chef. "Suggest ingredients" was removed.
- **Excel**: one workbook (Attendees, Rooms, Transport, Kitchen, Shopping, Gear) built on the server and written into
  the trip's Google Sheet in Drive through the Sheets API. Hourly cron plus the manager's **"Update my Excel"** button
  (cs: "Aktualizovat můj Excel"), rate-limited. Only when the data changed: the sheet is first copied into a
  "version history" subfolder; copies older than 48 hours are deleted. Sheet ID, folder ID and service-account key
  are secrets. The separate `.xlsx` downloads on the manager pages are removed; the employee import stays.
- Registration stays closed after deploy until the manager opens it from the Overview (template opening date: Mon 7
  Dec; the dates can be dragged on the Overview timeline).
- **Deploys** run only by hand (GitHub Actions → Deploy, on `main`). HQ opens PRs and merges them with the GitHub CLI
  after the owner's yes in chat.
