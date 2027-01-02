# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A volunteer scheduling app for a church: manage recurring schedules (worship band, greeters,
ushers, ...) and one-off events (rummage sale, ...), let volunteers self-manage their availability
and team membership, and let admins auto-schedule volunteers fairly over a rolling lookback window
with manual override. Designed to run as a single Node process on a Raspberry Pi.

## Commands

Run from the repo root (npm workspaces monorepo: `apps/api`, `apps/web`, `packages/shared`).

```bash
npm install
cp .env.example apps/api/.env      # fill in BETTER_AUTH_SECRET at minimum, see below

npm run dev                        # apps/api (tsx watch, :3000) + apps/web (Vite, :5173) together
npm run build                      # builds shared -> web -> apps/api, in that order (order matters)
npm run start                      # runs the production build; api/dist/server.js serves the built SPA itself
npm run typecheck                  # typechecks all three workspaces (run before considering a change done)

npm run db:generate -w apps/api    # generate a Drizzle migration after changing apps/api/src/db/schema/*
npm run db:migrate                 # apply migrations (creates apps/api/data/lhcc.sqlite)
npm run db:seed                    # create the first admin from SEED_ADMIN_EMAIL/PASSWORD in .env
```

Single-workspace equivalents: `npm run <script> -w apps/api`, `-w apps/web`, `-w packages/shared`.
`packages/shared` must be rebuilt (`npm run build -w packages/shared`) after editing its schemas —
`apps/api` and `apps/web` resolve `@lhcc/shared` to its built `dist/`, not its source, so a stale
build silently hides type errors until you rebuild it.

### Tests

Run `npm run build` first: tests and typecheck read `@lhcc/shared` from `dist/`.

- `npm test` — vitest, `apps/api/test/`. Each file gets a throwaway SQLite database and a mocked
  mailer (`test/setup.ts`). `access.test.ts` lists every route as admin, signed-in or public and
  fails on an unlisted one, so add new routes there. `migrations.test.ts` checks the journal order
  and that the schema has no change without a migration.
- `npm run test:e2e` — Playwright, `e2e/`. Runs the built app on demo data (`e2e/demo-data.mjs`) on
  desktop and phone sizes; fails on console errors, failed API calls and sideways scrolling, and
  puts a screenshot of each page in `playwright-report/`. Screenshots are for looking at, not
  compared pixel by pixel. Add new pages to `e2e/pages.spec.ts`.
- `node e2e/upgrade-check.mjs <built checkout of main>` — migrates a database made by main's code
  with this branch's migrations and checks nothing is lost.

GitHub Actions (`.github/workflows/ci.yml`) runs all three on every pull request.

### Before merging

A merge to `main` is live on the Pi within about 5 minutes.

- Stephen reviews and merges. Don't merge yourself unless Stephen has said you may.
- All CI checks must pass on the branch with the latest `main` merged into it.
- Never skip or delete a failing test to get a check to pass.
- For a UI change, look at the screenshots in the CI `browser-report` artifact.
- A change in behavior comes with a test that would fail without it.

Minimum `.env` for local dev (full list in `.env.example`):
```
BETTER_AUTH_SECRET=some-long-random-string
BETTER_AUTH_URL=http://localhost:3000
TRUSTED_ORIGINS=http://localhost:5173
SEED_ADMIN_EMAIL=admin@example.com
SEED_ADMIN_PASSWORD=changeme123
```
Google sign-in is optional locally — without `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` the Google
button is hidden (`GET /api/login-options`). The login page leads with "Email me a sign-in link";
locally without SMTP that email lands in `apps/api/data/dev-outbox/` (open the `.html`, follow the
link). Set `APP_URL=http://localhost:5173` in `apps/api/.env` so email links open the Vite server.
"I have a password" reveals the password form (the seeded admin uses it).

## Architecture

### Shared schemas are the API contract

`packages/shared/src/schemas/*.ts` (zod) are imported by **both** sides: `apps/api` uses them as
Fastify route validators (`fastify-type-provider-zod`, route handlers typed as
`FastifyPluginAsyncZod`), and `apps/web` imports the same inferred types for its TanStack Query
hooks and forms. There is no codegen step and no tRPC — when a route's request/response shape
changes, edit the shared schema first, rebuild `packages/shared`, then update the route and the
frontend hook together.

### API structure (`apps/api/src`)

- `modules/<domain>/{routes.ts,service.ts}` — one pair per domain (assignments, availability,
  backups, events, notifications, occurrences, reports, scheduleNotifications, scheduling, teams,
  users). `routes.ts` handles auth/validation and DTO shaping; `service.ts` holds the Drizzle
  queries (or, for `backups`, calls into `jobs/backupDb.ts` + `lib/r2.ts` directly — there's no DB
  table backing it). Admin-only routes call `requireAdmin(request)` from `auth/plugin.ts`;
  anyone-authenticated routes call `requireAuth(request)`.
  `modules/notifications` wraps `jobs/sendAvailabilityReminders.ts`'s admin-facing surface:
  `POST /api/admin/availability-reminders/send-now` calls `sendAvailabilityRemindersNow()` — an
  ad-hoc, 1-month-window nudge that deliberately does **not** read or write
  `availability_reminder_cycles`, so it can't perturb the automated monthly cycle's own
  state/counts; `GET /api/admin/availability-reminders/status` reads the last send (cron or
  manual) from `availability_reminder_sends`, a separate append-only log both send paths write to
  specifically so "last sent" reflects either one, not just the cycle table.
  `modules/scheduleNotifications` is the one exception to "one route file per domain, one
  concern" — `POST /api/schedule/notify` emails every active member of every team involved in a
  batch of occurrences (not just who's assigned) the full named roster, via `lib/mailer.ts`, and
  logs the send in `schedule_notification_batches` + `..._batch_occurrences` + `..._recipients`
  for audit/dedup purposes — each recipient's copy also has a "You're scheduled to serve" callout
  if they're assigned, and a personal login-free `/respond` link (see `modules/respond` below); `GET /api/admin/schedule-notifications/last-sent` aggregates that log
  by event (`getLastNotifiedByEvent`, `MAX(createdAt)` grouped through the batch-occurrences join)
  for the same kind of admin visibility. There's deliberately no separate "batch" auto-schedule
  endpoint — the frontend instead loops the existing `POST /api/occurrences/:id/auto-schedule`
  once per selected occurrence id (`useAutoScheduleSelected`), the same way
  `POST /api/schedule/notify` already takes an explicit `occurrenceIds` list (the Batch Schedule
  spreadsheet passes exactly the occurrences it's showing; see below). Sequential, not parallel: `autoScheduleOccurrence`'s fairness ranking re-queries
  the DB each call, so it already sees assignments made earlier in the same run.
- `db/schema/auth.schema.ts` — hand-written to match what `@better-auth/cli generate` would produce
  (user/session/account/verification), extended with better-auth's `additionalFields` (`role`,
  `phone`, `active`, `receiveAvailabilityReminders` on `user`). These additionalFields **are**
  returned directly on `session.user` by better-auth — no extra query needed to read a caller's
  role. `receiveAvailabilityReminders` (default `true`) is the volunteer's own opt-out from the
  automated availability-reminder emails — self-toggleable via `PATCH /api/me/preferences`
  (`modules/users/routes.ts`, `requireAuth`-gated, updates only the caller's own row) and also
  admin-editable via the existing `PATCH /api/admin/users/:id`. Both `runAvailabilityReminderCycle`
  and `sendAvailabilityRemindersNow` (`jobs/sendAvailabilityReminders.ts`) filter it out at every
  send point, including mid-cycle followups, so opting out stops reminders immediately rather than
  just skipping the next kickoff.
- `db/schema/core.schema.ts` — the domain model (see below) plus Drizzle `relations()` used by
  relational queries (`db.query.X.findMany({ with: {...} })`) throughout the service layer.
- `auth/plugin.ts` — better-auth speaks the Fetch API (`Request`/`Response`); Fastify doesn't, so
  this hand-adapts Fastify's request/reply to/from a `Request`/`Response` and mounts it at
  `/api/auth/*`. It also decorates every request with `request.session` up front. `requireAuth`
  rejects (403) any session where `user.active === false` — this is the actual enforcement point
  for the Google sign-in approval gate described next; the frontend (`RequireAuth.tsx`) mirrors
  the same check to show a "pending approval" screen instead of a confusing error.
- `auth/auth.ts` — there is no public sign-up. A `hooks.before` rejects (403) `/sign-up/email`
  requests over HTTP; `createUser` and `db/seed.ts` still call `auth.api.signUpEmail`, which has no
  `request` (so don't pass `asResponse`/`request` to those calls). `emailAndPassword.disableSignUp`
  would block them too. `active` defaults to `true` for those server-side creations, and a
  `databaseHooks.user.create.before` hook forces `false` for any account created while handling a
  request (`context.request`), i.e. a first Google sign-in, whether by OAuth callback or by posting
  an ID token to `/sign-in/social`. New Google sign-ins can do nothing until an admin checks
  "Active" for them on the Users page.
- Passwordless sign-in: `auth/auth.ts` enables better-auth's `magicLink` plugin
  (`disableSignUp`, hashed tokens, 60-minute expiry) and sessions last 180 days — many volunteers
  are older and can't manage a password, so they type their email, get a "Sign me in" email, and
  then rarely see the login page again. `sendMagicLink` silently skips unknown/inactive addresses
  (no account creation, no "does this email exist" leak). The email deliberately links to the SPA's
  `/signin-link` page, not better-auth's verify URL: verify consumes the single-use token on the
  first GET, and email security scanners pre-open links, which would burn the token before the
  person taps it. `/signin-link` only navigates to verify on a button tap.
  `POST /api/admin/users/:id/send-welcome` (`modules/users/welcomeEmail.ts`, records
  `user.welcomeEmailSentAt`) is sent **only** by an admin clicking "Send welcome email" on the Users
  page (also offered in the post-create toast) — never automatically on user creation. It's the one
  email action outside `/admin/reminders`, because it's per-person.
- `jobs/` — `generateOccurrences.ts` (materializes recurring events into dated `event_occurrences`,
  see below), `ensureSystemTeams.ts` (provisions the "All Volunteers" team), `backupDb.ts` (nightly
  SQLite backup, always kept locally; also uploads to Cloudflare R2 via `lib/r2.ts` and prunes the
  bucket to the last `R2_BACKUP_RETENTION_COUNT` when `R2_*` env vars are set — optional, no-ops
  otherwise), `sendAvailabilityReminders.ts` (daily; kicks off a monthly reminder cycle per user
  with unset availability dates in the next 2 months, then follows up every 2 days up to 4 total
  sends via `lib/mailer.ts`, tracked in `availability_reminder_cycles`). All are wired into
  `server.ts` via `node-cron`; `generateOccurrences`/`ensureSystemTeams` also run once on boot,
  while `sendAvailabilityReminders`/`backupDb` only run on their cron schedule.
  `sendAvailabilityReminders` is state-driven off `availability_reminder_cycles` (not in-memory),
  so a missed run or restart just resumes from what's stored. Admins can switch the automatic
  cycle off/on from `/admin/reminders` (`PUT /api/admin/availability-reminders/automatic`): the
  flag lives in the key/value `app_settings` table behind `lib/settings.ts` (a missing row means
  the default, on), and `runAvailabilityReminderCycle` itself checks it and returns
  `skipped: true`. "Send now" ignores it. Turning it back on marks open cycles from earlier months
  exhausted, so a long pause doesn't release a burst of stale followups next to the new kickoff. `runDatabaseBackup()` is also called
  directly (not through cron) by `POST /api/admin/backups/run`, so admins can trigger an immediate
  backup from the Reports page.
- `modules/scheduling/fairness.ts` + `autoSchedule.ts` — the fairness ranking and greedy auto-fill
  algorithm; also reused by the manual "assign a volunteer" dropdown (`GET
  /api/occurrences/:id/eligible-candidates`) so manual picks are fairness-ordered too.
  `getFairnessRankedCandidates` takes an `eventId` param and ranks whoever served on that event's
  immediately-previous occurrence behind everyone else as a tiebreak (`recentlyServedSameEvent`) —
  a soft "don't repeat consecutive weeks" preference, inserted before the `lastServedAt` tiebreak
  since it's deliberately targeted at this one event rather than global history. It never excludes
  a candidate, so a small volunteer pool can still repeat when nobody else is available.
  `autoScheduleOccurrence` also takes an optional `roleNameFilter?: string[]` — when set, only
  roles whose `name` is in that list get processed (e.g. schedule just "Singers" now, leave
  "Greeters" for later); `POST /api/occurrences/:id/auto-schedule`'s optional `roleNames` body
  field passes straight through. Role names for the filter UI come from each occurrence's own
  materialized `volunteer_roles` (`roleNames` on `OccurrenceSummary`, mirroring the existing
  `teamNames` field) rather than `event_role_templates`, so it works for one-off events' ad-hoc
  roles too, not just recurring events' templated ones.
  `modules/scheduling/availabilityGaps.ts` sits alongside them for the same reason (crosses
  teams/occurrences/availability) — `getUnsetAvailabilityDates()` finds occurrences a user's teams
  are involved in where they have **no** availability row at all, which is a different predicate
  than `availability/service.ts`'s `isUserAvailableOn()` (that checks for an explicit `available`
  row; an explicit `unavailable` row must NOT count as a gap needing a reminder). It also skips any
  occurrence whose `event.active` is `false` — an archived/inactive event's occurrences must never
  generate a reminder, even if the volunteer's team is still otherwise involved in it.
- `modules/respond` + `lib/responseTokens.ts` — **public, no-session** endpoints
  (`/api/respond/:token[/dates/:date]`) behind the answer buttons
  ("available on all of these" / "Choose which dates") in availability-reminder emails, landing on the public `/respond` SPA page. Every email mints a
  fresh random token (only its SHA-256 is stored in `availability_response_tokens`, 30-day TTL,
  pruned by the reminder job); a token can read/write only that one user's availability and
  nothing else, and resolves to nothing for an inactive user. The email buttons carry the answer
  as `?d=<dates>&s=<status>`, but `/respond` shows a one-tap confirm instead of saving on page
  load — email security scanners open every link, so saving on GET would answer for people.
  The reminder email also has an "Edit my availability" button to the same token page (no sign-in
  needed), and names the person's teams (`getAnsweringTeamNames`: "All Volunteers" only if they're
  on no other), as do `/respond` and `/availability` (`components/AnsweringFor.tsx`).
  `GET /api/respond/:token` also returns the person's upcoming assignments, so the link in
  schedule-notification emails doubles as a no-login "my schedule" page. Exists because volunteers were
  replying to the email instead of clicking through to a page that required a login.
  `GET /api/admin/availability-grid` (`getAvailabilityGrid` in `scheduling/availabilityGaps.ts`)
  powers `/admin/availability` ("Who's Answered?"), a users × dates grid where one click per cell
  records an answer — for transcribing replies/phone calls from people who don't use the buttons.
- `lib/emailLayout.ts` — shared large-type, table-based email HTML (`emailLayout`, `emailButton`)
  and `appUrl()` for links (`APP_URL`, defaulting to `BETTER_AUTH_URL`; only differs in local dev).
  Without SMTP configured and outside production, `lib/mailer.ts` writes each email to
  `apps/api/data/dev-outbox/*.html` instead, so email content/links can be checked locally.
- `lib/mailer.ts` — outbound email via Gmail/Google Workspace SMTP (nodemailer + an app password),
  same optional/no-op-when-unconfigured pattern as `lib/r2.ts` (`isMailerConfigured()` /
  `sendMail()`). No transactional email API — deliberately reuses the church's existing Workspace
  account instead of a new service.
- `deploy/` — `setup.sh` is both first-time setup and the update script (pull `main`, `npm ci`,
  migrate, seed, build, refresh systemd unit, restart). It re-execs under sudo; git/chown/systemd run as root,
  but `npm ci`/migrate/seed/build run as `lhcc` (`as_app`, with `HOME` = lhcc's home, falling back to `/var/lib/lhcc-volunteers`, and its `.npm`/`.cache` chowned back to lhcc each run)
  after a `chown -R` of the checkout — npm runs install scripts as the directory's owner, so
  running npm as root left better-sqlite3 unbuilt ("Could not locate the bindings file") in
  production. It also exports an absolute `DATABASE_PATH` resolved against the repo root, because
  `db:migrate`/`db:seed` run from `apps/api/` while the service's relative path resolves from the
  repo root. `setup-auto-update.sh` (run once)
  installs `lhcc-volunteers-update.timer`, which runs `auto-update.sh` as root every 5 minutes:
  `git fetch`, and if `origin/main` differs from `/var/lib/lhcc-volunteers-update/deployed-commit`
  it runs `setup.sh`. A failed commit is recorded in `failed-commit` and not retried until main
  moves. `setup.sh` must stay non-interactive and must leave the checkout clean (hence `npm ci`,
  not `npm install`) or unattended deploys break.

### Data model

`events` (definition: name, location, recurring flag + RRULE + timezone, or one-off) →
`event_role_templates` (what roles a recurring event needs each time) → `event_occurrences`
(concrete dated instances, materialized ahead by `OCCURRENCE_HORIZON_WEEKS`, one row per date,
unique on `(eventId, startAt)`) → `volunteer_roles` (the actual per-occurrence opportunity,
optionally `stackable`) → `assignments` (user ↔ role, `status` scheduled/confirmed/declined/completed).
One-off events write their single occurrence + roles directly at creation (no generator run),
but still store `event_role_templates` (linked via `sourceTemplateId`) so the Edit Event page can
list/edit "Roles needed" the same way for both kinds; one-off events created before that change
have no templates. Adding/removing a template via `/api/events/:id/role-templates`
(`events/service.ts::addRoleTemplate`/`deleteRoleTemplate`) also adds/removes the matching role on
every already-materialized **future** occurrence — removal skips any role that already has an
assignment — so a template change shows up on upcoming dates immediately instead of only on
dates generated past the horizon. Re-adding a template **adopts** a same-name
(trimmed, case-insensitive) detached role (`sourceTemplateId = null`, e.g. the one left behind by
that skip) on each future date instead of inserting a duplicate beside it.
`jobs/dedupeOccurrenceRoles.ts` (runs on boot, idempotent) merges duplicates that already exist
from before that fix: per occurrence, when exactly one same-name role is template-linked, the
detached ones' assignments move onto it and they're deleted; other duplicate shapes are left for
an admin to remove by hand via `DELETE /api/occurrences/:id/roles/:roleId` ("Remove role" on
`/admin/occurrences/:id`, which flags same-name roles as "Duplicate"; cascades to assignments,
behind a confirm modal that names who'll be unassigned).

Tags are short free-text extras ("Choir sings") that aren't a team or role. They live in two JSON
columns: `events.tags` (every date) and `event_occurrences.tags` (that date only). Nothing is
copied at generation time — readers merge the two with `mergeTags()` from `@lhcc/shared`
(`OccurrenceSummary.tags`). `regenerateOccurrencesForEvent` carries a date's tags over when it
replaces that date (e.g. a time change). `components/Tags.tsx` has the chips and editors: event tags
wait for EventEditor's Save; date tags save immediately (occurrence page and Batch Schedule).
Emails don't include tags.

**Children.** `user.email` is unique (it's the sign-in key), so a child who shares a parent's
address has `user.parentEmail` set and, until they have their own, a placeholder
`<id>@no-email.invalid` in `email`. `lib/contact.ts` is the only place that knows this: send to
`addressesFor(user)` / `groupByAddress()` (never `user.email` directly) and expose
`ownEmail(user.email)` (null for the placeholder) in API responses. Reminder and schedule emails
are one per address, with a section, buttons and token per family member, so a parent gets one
email for themselves and their children; a child with their own address also gets their own.
Admins edit both addresses on the Users page ("Edit emails"); a sign-in address can only be
changed for a child or when it's missing.

`teams` / `team_memberships` are separate from all of the above. `DELETE /api/teams/:id`
(`teams/service.ts::removeTeam`) refuses (409, naming the events) while any role template or
upcoming occurrence's role uses the team; otherwise it hard-deletes, or — if past
`volunteer_roles` still reference it — archives it (`active = false`, memberships dropped) so
history keeps its name. `listTeams` and the team-summary report hide inactive teams, and
`createTeam` with an archived team's name restores that team instead of 409ing. One team is special:
`teams.isSystemTeam` marks the auto-provisioned "All Volunteers" team, which has **no real
`team_memberships` rows** — `fairness.ts` and `modules/teams/service.ts` special-case it to treat
every active user as a member. Assign a role to this team when it can be filled by anyone.

`availability` rows are single-day (`startDate === endDate`), upserted per date via
`PUT /api/availability/(me|:userId)/dates/:date` — not a freeform date-range picker. No row for a
date means "hasn't responded," which is treated as unavailable but is distinguishable in the UI
from an explicit `status: 'unavailable'`. A row may carry a volunteer's `comment` for that date ("have to
leave early"), set only on an answered date via `PUT .../dates/:date/comment` (me, admin, and
`/api/respond` variants); changing the status keeps it, clearing the answer deletes it. It's shown
only through admin endpoints (schedule grid, eligible candidates, availability grid), never on the
occurrence DTO that volunteers can read.

### Frontend structure (`apps/web/src`)

- `api/hooks.ts` — every TanStack Query hook lives here (single file, grouped by domain); `api/client.ts`
  is the thin fetch wrapper. Add new hooks here rather than calling `fetch` from components.
- `routes/` — volunteer-facing pages; `routes/admin/` — admin-only pages, gated by `RequireAdmin` in
  `App.tsx` (`RequireAuth` for anyone-signed-in routes). Occurrences have two views over the same
  data: `/admin/occurrences/:id` (full edit) and `/occurrences/:id` (read-only, for volunteers via
  a direct link). The Calendar doesn't navigate to either — it opens a popup (`OccurrencePopup`) with
  the same read-only roster (`components/OccurrenceRoster.tsx`, shared with `/occurrences/:id`)
  and admins get an "Edit assignments" link from there.
  `/admin/schedule` (`BatchSchedule.tsx`) is a spreadsheet for **one recurring event** at a time:
  dates across, one row per role *slot* down (a 2-person "Greeter" role is rows "Greeter #1/#2",
  so each cell holds one volunteer), fed by `GET /api/admin/schedule-grid`
  (`scheduling/scheduleGrid.ts` — every non-canceled occurrence in range, roles with their
  template `sortOrder` for row order, non-declined assignees with their own availability answer
  for that date). Clicking a cell opens a picker grouped by availability (from
  `eligible-candidates`, which now also returns a three-way `availabilityStatus`); picking saves
  immediately, replacing whoever was in the slot (delete-then-create, with the old person
  restored if the create fails), with Undo. Undo runs from a toast after the picker has
  unmounted, so its steps use `mutateAsync` — `mutate(..., { onSuccess })` callbacks are skipped
  after unmount. "Auto-schedule empty slots" runs `useAutoScheduleSelected` over every date shown
  (optional role-name checklist) and, as always, only fills empty slots. One-time events in the
  range are just linked below the grid. The grid query is keyed under `['occurrences', ...]` so
  every assignment/auto-schedule mutation's existing invalidation refreshes it.
  `components/OccurrencePicker.tsx` factors out "pick a date range, then check off occurrences
  grouped by event (with a 'Select all' per group)" into `useOccurrencePicker()` +
  `<DateRangeFields>` + `<OccurrenceGroupList>`, now used only by `/admin/reminders`'s "Custom
  schedule notification" section (`POST /api/schedule/notify`).
  Every bulk email-sending action in the app lives on `/admin/reminders` (`Reminders.tsx`) — the per-person welcome email on the Users page is the deliberate exception — nothing
  outside that page calls `useSendAvailabilityRemindersNow`/`useSendScheduleNotifications` — and
  every one of them is gated by a confirm `Modal` before sending, never a bare button. Three
  sections: an Availability Reminders card (`sendAvailabilityRemindersNow`, "Send now" is a
  1-month-window nudge separate from the automated cycle — see below — and shows the last send's
  time/count/trigger from `GET /api/admin/availability-reminders/status`); a "Remind chosen
  volunteers" card (quick, event-based, auto-scoped to the next month, with a per-event
  "notified Xh ago" badge from `GET /api/admin/schedule-notifications/last-sent`); and the
  "Custom schedule notification" section (moved from Batch Schedule) for hand-picking specific
  occurrences across any date range instead of the quick per-event shortcut.
- `components/AvailabilityDateList.tsx`'s `HORIZON_DAYS` (how far out volunteers can respond) is
  intentionally wider than `jobs/sendAvailabilityReminders.ts`'s `WINDOW_MONTHS` (how far out the
  automated reminder nags) — filling in further ahead than the reminder's own window means fewer
  trips back to the page. It also deliberately doesn't show per-date team/role names (unlike
  `OccurrenceSummary.teamNames`/`roleNames`, which the admin-facing pages do show) — a volunteer
  choosing Available/Unavailable doesn't need that to make the decision.
- `index.css` — design tokens (CSS custom properties for the church's brand colors/fonts) plus
  utility classes (`.btn`/`.btn-primary`/`.btn-secondary`/`.btn-ghost`/`.btn-danger`, `.card`,
  `.badge`/`.badge-success`/`.badge-warning`/`.badge-danger`). Use these instead of ad hoc inline
  hex colors when adding UI. Also the one place with real `@media (max-width: 640px)` rules —
  `AppLayout.tsx`'s nav can't collapse via inline styles alone (no media queries there), so it
  hides `.app-nav` and shows a `.nav-toggle` hamburger button behind that breakpoint, toggled by
  local `menuOpen` state that also resets on every route change.
- Admin edits save the moment you pick something wherever possible, with feedback via
  `components/Toast.tsx` (`useToast()`, a "Saved"/"X assigned — Undo" toast) — e.g. picking a
  name in the occurrence page's assign dropdown or the Teams page's add-member dropdown saves
  immediately, no separate Assign/Add button. This is deliberate: non-technical admins kept
  picking someone and navigating away without clicking the button. Where a page genuinely needs
  an explicit Save (`EventEditor.tsx`), *everything* on it (details, new roles, removed roles)
  stays pending until that one Save, behind an "unsaved changes" bar and
  `components/useUnsavedChangesWarning.ts` (beforeunload + capture-phase link-click confirm,
  since `<BrowserRouter>` has no `useBlocker`). Don't reintroduce mixed instant/pending saving
  on one page.
- `components/WelcomeTour.tsx` is the skippable first-visit tour (Calendar → Availability → Teams)
  for non-admins. Finishing or skipping it sets `user.tourSeenAt` (`POST /api/me/tour-seen`), so it
  follows the person across devices. Parents (`childNames` on `/api/me`) get an extra note on the
  Availability step, since children are answered for from the emails. Its text describes those three pages: update it when they
  change.
- `components/StackedBarChart.tsx` is a hand-rolled CSS bar chart, not a charting library —
  `recharts` (both v2 and v3) renders invisible/broken bars in this environment; don't reintroduce it.

## Gotchas

- **Timezone: availability is keyed by Eastern calendar date.** Every user is in Eastern time,
  and "which date is this occurrence on?" must agree between server and browser, so anything that
  turns an occurrence's `startAt` into an `availability` date key uses `toAppDateKey()` from
  `packages/shared/src/dates.ts` (`APP_TIMEZONE = 'America/New_York'`) — server (reminder gaps,
  fairness's available check, email links) and web (Availability page, Calendar grouping) alike.
  Server-rendered times (emails) use `formatInAppTimezone()` from `lib/dates.ts`, because plain
  date-fns `format` uses the server's own clock (the Pi may be UTC → a 10am service prints as
  3:00 PM). `toUtcDateOnly` remains only for rrule expansion in `generateOccurrences.ts`, whose
  dates really are UTC midnights. Browser-side display still uses the browser's clock, which is
  fine as long as users are in Eastern time.

- `import rrulePkg from 'rrule'; const { rrulestr } = rrulePkg;` — a named import
  (`import { rrulestr } from 'rrule'`) throws under Node's ESM loader for this package.
- Zod v4, not v3. `idSchema` in `packages/shared` is `z.string().min(1)`, deliberately **not**
  `.uuid()` — better-auth generates non-UUID IDs for `user`/`session`/`account`, while this app's
  own tables use `randomUUID()`. Don't tighten it.
- Root `package.json` has an `overrides` block pinning `react`/`react-dom` to a single version.
  This is load-bearing: better-auth's optional React client dependency was getting hoisted
  separately from `apps/web`'s own React, causing a duplicate-React-copy "Invalid hook call" bug.
  Don't remove it without re-verifying.
- **npm 12 doesn't run dependency install scripts unless they're allow-listed.** Root
  `package.json` `allowScripts` approves `better-sqlite3` (builds/downloads its native binary) and
  `esbuild` (used by tsx/Vite), and denies `fsevents` (macOS-only). If one is missing, npm 12 skips
  it with only a warning and `npm ci` still succeeds, so better-sqlite3 later throws "Could not
  locate the bindings file". This happened in production. A new dependency with a native build
  needs an entry here too. `deploy/setup.sh` checks that better-sqlite3 loads right after
  `npm ci`. npm 11 only warns about this field.
- SQLite runs in WAL mode with `foreign_keys = ON` (set in `db/client.ts`); the "max one role per
  occurrence unless stackable" rule is enforced in application code (`modules/assignments/service.ts`),
  not a DB constraint — SQLite can't express that cross-table rule as one.
- Any user row created in `modules/users/service.ts::createUser` (both the password and
  Google-only invite branches) or `db/seed.ts` must set `emailVerified: true`. better-auth's
  account linking has *two* separate trust gates: `accountLinking.trustedProviders` (auth/auth.ts,
  trusts Google) and `requireLocalEmailVerified` (defaults to `true`, undocumented in this
  codebase before it caused a real `?error=account_not_linked` bug in production) — the latter
  additionally requires the *existing* local user to already be verified before a new provider can
  link to it. Leaving `emailVerified: false` on an admin-created row permanently deadlocks that
  volunteer's first Google sign-in: the row can only become verified *by* linking, which is
  blocked *because* it isn't verified yet.
- `DELETE /api/admin/users/:id` (`modules/users/service.ts::deleteUser`) is a hard delete, not a
  soft-disable (that's what the existing `active` toggle is for). Most FKs to `user.id` cascade
  (assignments, availability, team_memberships, sessions), but a few "who did this" audit columns
  deliberately don't (`events.createdBy`, `assignments.assignedByUserId`,
  `schedule_notification_batches.sentByUserId`) — deleting a user with any of that history throws
  a SQLite foreign key error, which `deleteUser` catches and turns into a 409 pointing the admin at
  `active: false` instead. Also blocks deleting your own account (400).
