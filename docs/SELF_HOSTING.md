# QRForge: self-hosting and development guide

The full guide to running QRForge locally and deploying your own instance. For an overview, screenshots and the quick
start, see the [README](../README.md).

QRForge is a self-hostable QR-code platform. People create QR codes of 20 types (URLs, vCards, menus, PDFs, WiFi
and more), design them with colours, shapes, frames and logos, and download them as PNG, SVG, PDF or EPS. Dynamic
codes come with scan analytics, hosted landing pages, passwords, expiry dates and smart redirects. The app supports
teams, custom domains and optional Polar.sh billing if you run it as a paid service.

It is built to **run on free tiers**. The static site can live on any static host; this guide uses Hostinger shared
hosting as the example:

| Piece                                                   | Tech                                                                  | Runs on                                       |
| ------------------------------------------------------- | --------------------------------------------------------------------- | --------------------------------------------- |
| Marketing site, help center, legal pages                | Astro 7 (static) + Tailwind v4 + Pagefind                             | your existing **Hostinger** plan (FTP upload) |
| Dashboard app `/app/*`                                  | React 19 SPA inside the Astro site (react-router 7, TanStack Query 5) | Hostinger (same upload)                       |
| API `/api/*`, files `/f/*`, short links + landing pages | Hono 4 on **Cloudflare Workers**                                      | Workers free                                  |
| Database / files                                        | Cloudflare **D1** / **R2**                                            | free tiers                                    |
| Email / billing                                         | Resend HTTP API / Polar.sh HTTP API                                   | free / pay-per-transaction                    |

`docs/SPEC.md` is the build specification and is the source of truth.
The brand name, domain and support email are set in **one file**, `packages/shared/src/brand.ts`.

```
apps/web/          @qrforge/web     Astro site + React SPA (src/app/**)
apps/worker/       @qrforge/worker  Hono worker: API, scans, landing pages, cron, webhooks (+ D1 migrations)
packages/shared/   @qrforge/shared  brand, tokens, plans, QR types + zod schemas, design & rules, API contracts, utils
packages/qr/       @qrforge/qr      QR matrix + SVG/EPS renderer (pure TS, browser + worker)
scripts/           repo tooling (Windows long-path helper)
```

The packages ship TypeScript source (`exports` point at `src/*.ts`), so there is no package build step.

---

## Local development

**Requirements:** Node **22.12+** and npm 10+. Node 23 also works, but npm prints engine warnings. You don't need a
Cloudflare account for local work: wrangler and Miniflare simulate D1, R2 and rate limits.

```bash
npm install
cp apps/worker/.dev.vars.example apps/worker/.dev.vars   # then set SESSION_SECRET (see below)
npm run db:migrate:local                                # creates the local D1 database
npm run dev                                             # worker on :8787 + web on :4321
```

To generate a `SESSION_SECRET`, run `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.

- Website: http://localhost:4321
- Dashboard: http://localhost:4321/app
- API and short links: http://localhost:8787 (`/health`, `/api/*`, `/f/*`, `/:slug`)

### Signing in during development (dev login flow)

Sign-in is passwordless: magic links plus optional Google.

1. Open http://localhost:4321/app. You are sent to `/app/login`.
2. Enter any email address. The API (`POST /api/auth/magic-link`) runs with `ENVIRONMENT=development`, so it returns
   the sign-in link as `devLink`. The login page shows the link as a button. The "email" is also printed in the
   `wrangler dev` console, because emails are only logged when `RESEND_API_KEY` is empty.
3. Click the link. `GET /api/auth/verify` only shows a small confirm page ("Sign in to QRForge as an***@example.com").
   Press **Sign in**: the page's form posts the token to `POST /api/auth/verify`, which uses the one-time token, sets
   the `qf_session` cookie and redirects you to `/app`. The first login creates your user and a workspace with a
   7-day Advanced trial.
4. For the staff area (`/app/admin`), sign in as an address listed in `ADMIN_EMAILS`. The default in `.dev.vars` is
   `admin@example.com`.

**Demo account with sample data.** With `npm run dev` running, run `node scripts/seed-demo.mjs`. It signs in as
`admin@example.com` (an admin in dev), sets that workspace to Professional through the admin override, creates three
folders and 10 sample codes (menu, feedback, coupon, vCard, links, event, app stores, URL and phone, plus a static
WiFi code) and, when the local scans table is empty, 30 days of scan history with daily rollups and feedback ratings. Pass
`--email you@example.com` to seed another account or `--no-history` to skip the history. It only runs against
localhost. Then sign in as that address as described above.

Cookies are host-only on `localhost`, and browsers share them across ports. That is why the SPA on :4321 can call the
API on :8787 with `credentials: 'include'`.

Why the confirm page: email security scanners (Outlook Safe Links, Mimecast, corporate proxies) open every link in a
message. If a GET signed people in, the scanner would burn the single-use token and the real click would say "link
expired". GET and HEAD never touch the token; only the POST does. The POST must carry an `Origin` (or, failing that,
a `Referer`) equal to the API's own origin, which blocks login CSRF (someone making your browser sign in to their
account); the global origin guard in `apps/worker/src/lib/http.ts` allows the API origin for this one route. The page
has a strict CSP (no scripts, `form-action` limited to the API and `APP_URL`), `X-Frame-Options: DENY`, `noindex`
and `Referrer-Policy: same-origin`.

### Useful scripts

| Command                                  | What it does                                                                           |
| ---------------------------------------- | -------------------------------------------------------------------------------------- |
| `npm run dev`                            | worker (`wrangler dev`, :8787) + web (`astro dev`, :4321) via concurrently             |
| `npm run build`                          | web: `astro build` + Pagefind index + dist checks; worker: dry-run bundle               |
| `npm run typecheck`                      | `tsc` in every workspace (+ `astro check` for the web)                                 |
| `npm run lint`                           | ESLint for the whole repo (typescript-eslint + React hooks rules)                      |
| `npm test`                               | Vitest in every workspace (the worker tests boot a real local D1/R2 through Miniflare) |
| `npm run db:migrate:local`               | `wrangler d1 migrations apply qrforge --local`                                         |
| `npm run deploy:worker`                  | `wrangler deploy --env production`                                                     |
| `npm run format`                         | Prettier                                                                               |
| `npm run polar:setup -w @qrforge/worker` | creates the six Polar products and prints their ids                                    |

### Storage quota and file clean-up

Uploads (`POST /api/uploads`) count toward the plan's `storageBytes` limit (Starter 100 MB, Advanced and the trial
1 GB, Professional 5 GB), tracked per workspace in `orgs.storage_bytes` (migration `0002_storage.sql`). The bytes are
reserved atomically before the R2 write, so parallel uploads can't overshoot; over the limit the API answers 402
`plan_limit` with `limit: "storageBytes"` and the upgrade dialog opens. Deleting a code for good, deleting a template
or replacing/removing the brand-kit logo deletes the files nothing else uses and gives the bytes back
(`apps/worker/src/lib/storage.ts`). The daily cron also sweeps orphans: it walks `o/` in R2 a few pages per run
(resuming where it stopped, `cron_state`), and deletes files older than 24 hours that no code, template or brand kit
references (one pass over a workspace's codes per run, not one query per file). Workspaces that existed before
migration 0002 start with a counter of 0.

Takedowns: blocking a code (one by one, or through a blocked domain) moves the uploads only that code uses from `o/`
to the non-public prefix `q/` (nothing serves `q/`) and purges cached copies; unblocking moves them back. Staff can
take any single file offline in **Admin → Files** (`POST /api/admin/files/quarantine {key}`, a key or a `/f/…` link)
and undo it there (`/api/admin/files/restore`). Support-ticket screenshots (`t/`) are deleted after 180 days, closed tickets after a year.

### When a plan ends: expiry and data retention

A workspace **expires** when its effective plan is `none` (`getEffectivePlan`, `packages/shared/src/plans.ts`): the
7-day trial ended without a purchase, or its subscription ended (canceled after the paid period, revoked, `unpaid`).
An admin plan override, or a subscription that is `active`, `trialing`, `past_due` (grace) or canceled but still inside
its paid period, keeps it active. Then everything stops:

- **Codes:** every dynamic code shows "This QR code has expired" (HTTP 410) with "Is this your code? Renew your plan to
  switch it back on." linking to `/app/billing`: redirects, landing pages, vCard / iCalendar downloads, feedback forms,
  password unlocks and the dashboard's own previews alike. No scans are recorded. Codes a member paused keep the
  paused page. **Static codes keep working** (WiFi, and static vCard / event / text codes): their content is printed in
  the pattern, so nobody can switch them off. New static link codes (URL, email, SMS, phone, location, WhatsApp) can't
  be created any more — those types are dynamic-only; existing ones keep working.
- **Files:** `/f/o/<orgId>/…` answers 410, checked before the per-location file cache, so a cached copy stops within the
  60 s plan cache. Copies browsers already cached (`immutable`) are outside the worker's control, and so is every file
  of the workspace **if `FILES_PUBLIC_URL` is set**: the R2 custom domain bypasses the worker, so direct file links keep
  working until the retention wipe deletes the objects (see "Serving uploads from R2 directly" below — leave it off
  unless you need it). During a D1 outage the scan path and `/f/` use the last known plan (24 h stale copy), but a copy
  whose own dates show it has ended (a trial past its end, a subscription canceled at period end whose period is over)
  counts as ended.
- **Dashboard API:** every workspace endpoint answers 402 `{"error":{"code":"plan_expired","message":…}}` except the
  allowlist in `EXPIRED_WORKSPACE_ALLOWED_API` (`packages/shared/src/api/me.ts`): `GET /api/me`; the account
  (`PATCH`/`DELETE /api/me`, deletion preview, data export, join notices); `/api/auth/*`; billing (`GET /api/billing`,
  checkout, portal); `/api/support/*`; `GET /api/team` and leaving (`DELETE /api/team/members/<own id>`);
  `POST /api/invites/accept`. Staff routes (`/api/admin/*`) are never locked. The lock is default-deny: `requireOrg(role)`
  locks every new route, a route opts in with `requireOrg(role, { allowExpired })`, and a test walks every registered
  route (`apps/worker/test/expiry-routes.test.ts`). The app shows a full-screen "Your plan has ended" lock screen
  everywhere except Billing, Settings (Profile, Privacy & data), Support, Invite and Admin.

Renewing (checkout, an admin override or a longer trial) switches everything back on at once, with the same short
links and data. The data is kept for **365 days** after the plan ended (`DATA_RETENTION_AFTER_EXPIRY_DAYS`); then the
daily cron deletes it (`apps/worker/src/lib/expiry.ts`).

**Dates are UTC calendar days.** The data is kept until the **end of its last day kept**: the UTC day on which the 365
days run out (`dataKeptUntilDay` in `packages/shared/src/plans.ts`), or a later day already promised in a deletion email
(`orgs.data_kept_until`, never lowered). Nothing is deleted before that whole UTC day is over; the first 09:00 UTC run
after it may delete. `Me.plan` carries `expiredAt` (+ `expiredAtExact`: false when that date is only an estimate, e.g.
backdated), `dataDeletionAt` (when the retention runs out: `expiredAt` + 365 days, or the start of a later promised
day) and `dataKeptUntil` (00:00 UTC of its UTC day = the last day kept, the date to show). The app and the emails
format dates with `formatUtcDate` (shared) and label them "(UTC)".

1. It records `orgs.expired_at` for newly expired workspaces (the trial end or the last subscription period end, never
   more than 30 days back — a backdated date is recorded as an estimate, `expired_at_exact = 0`) and clears it, with
   everything sent or promised for it, when access returns; the Polar webhook and admin changes clear it at once.
2. Owners and admins get three emails, each once per expiry, 30 and 7 days before the last day kept: "Your plan has
   ended", "…will be deleted in 30 days" and "…in 7 days". Each says "Your data is kept until the end of <date> (UTC).
   Renew before then to keep everything.", says "ended on <date>" only when that date is exact, links Billing and
   Privacy & data **of that workspace** (`/app/billing?org=<orgId>`, `/app/settings?tab=privacy&org=<orgId>`), states
   what the export contains and who can download it (owners and admins), and that members who are in no other
   workspace lose their accounts too. A late ("catch-up") final warning always promises at least 7 full days.
   **Claim ≠ delivery:** an email is claimed (`orgs.expiry_notice_claimed_at`, with the date it states →
   `data_kept_until`), then sent; only a real delivery raises `orgs.expiry_notice` and, for the final one, sets
   `orgs.final_notice_sent_at`. A failed send releases the claim; a claim older than an hour (a run that died) is
   released by the next run. In production **without `RESEND_API_KEY` nothing counts as delivered**: nothing is claimed,
   nothing is deleted, and `[cron] ALERT expiry notices cannot be delivered …` is logged. The emails have their own cap
   per run (`CRON_EXPIRY_EMAILS_PER_RUN`, default 15) and go out before the trial reminders; due emails left over are
   logged as `[cron] ALERT expiry notice backlog: N …`. The "trial ends in 2 days" reminder stays; there is no separate
   "trial ended" email.
3. A workspace is deleted when (checked by the candidate query, in code, and again by every deleting statement inside
   its D1 batch) its last day kept is over, it is still without a plan, has no plan override, its final warning was
   **delivered at least a day earlier**, and **nobody opened a checkout or the billing portal in the last 24 hours**
   (`orgs.checkout_started_at`, stamped by `POST /api/billing/checkout` and `/portal` before Polar is called — a payment
   whose webhook has not arrived yet never loses the workspace). Renewing Polar subscriptions (e.g. `unpaid`) are
   re-read at Polar first (if Polar says one is active again, the workspace is left alone) and then revoked. The rows
   are deleted within a **per-run D1 row-write budget** (`WIPE_ROW_WRITES_PER_RUN`, default 20,000 estimated rows
   written, index entries included): raw scans, daily rollups, feedback and usage counters in bounded chunks over as
   many runs as needed — the workspace stays locked meanwhile and a renewal stops the deletion — then codes, folders,
   templates, domains, subscriptions, invites, memberships and the workspace in one transaction. The codes' short links
   are **retired for good** (`retired_slugs`: nobody can register them again and take over printed codes; the same
   happens on the trash purge, a permanent delete and account deletion). Then its Cloudflare custom hostnames, R2 files
   (`o/<orgId>/`, `q/<orgId>/`), ticket screenshots and the accounts of people who were only in that workspace (staff
   excepted), with their sessions, sign-in tokens and tickets. Up to 10 workspaces per run; clean-up that fails is
   queued in `cron_state` (`wipe_cleanup`) and retried by the next run.
4. Safety net for a renewal that loses the race anyway: when a Polar webhook for an **active, trialing or past_due**
   subscription names a workspace that does not exist (with `metadata.org_id` present, only that workspace counts —
   never the customer's other one via `customer.external_id`), the worker revokes the subscription at Polar and logs
   `[polar] ALERT orphan subscription: …` (console.error) so staff can refund the customer. If Polar can't be reached
   the webhook answers 503 and Polar retries it.

Admin → Overview counts expired workspaces and deletions due within 30 days; the workspace list and detail show the
dates (`expiredAt`, `expiredAtExact`, `dataKeptUntil`, `dataDeletionAt`). Workspaces that expired before migration
`0004_expiry.sql` get `expired_at` at most 30 days back, so nobody loses data without the full warning schedule.
Migration `0005_expiry_hardening.sql` re-sends final warnings recorded by the 0004 code (it recorded them before
sending).

**Data export** (`GET /api/me/export`, works after a plan ended): the user's profile, memberships and support tickets,
plus — for every workspace where the user is **owner or admin** — its codes (each with the keys of the uploaded files
it uses), folders, templates, domains, feedback responses, daily scan totals (rollups + today's raw counts, no visitor
data), members, invites and subscriptions. No uploaded files, no secrets.

### Daily cron (09:00 UTC)

`apps/worker/src/cron.ts`, every task bounded per run and isolated (a failing task never stops the others): expiry
bookkeeping, the expiry emails (own cap `CRON_EXPIRY_EMAILS_PER_RUN`, default 15, sent first), the trial reminder (own
cap `CRON_TRIAL_EMAILS_PER_RUN`, default 10), the retention wipe (row budget `WIPE_ROW_WRITES_PER_RUN`) (above); trash
purge (codes trashed > 30 days; their slugs are retired); expired sessions, sign-in tokens, invites and webhook ids;
scan rollups into `scan_daily`, then raw scans and rollups older than 13 months; the R2 orphan sweep; old daily
counters, ticket screenshots (180 days) and closed tickets (1 year); unverified custom-domain claims (7 days). One log
line (`[cron] … expiryRecorded=… expiryBacklog=… orgsWiped=… wipeInProgress=… wipeRowWrites=… …`) summarises each run. Locally: `npm run dev -w @qrforge/worker --
--test-scheduled`, then open `http://localhost:8787/__scheduled`.

### Tests

- `packages/shared`: payload encoders, plan resolution, schemas and utilities.
- `packages/qr`: rasterises rendered SVGs with resvg and decodes them with jsQR.
- `apps/worker`: `test/helpers.ts` provides the test harness:
  `createTestEnv()`, `resetDb(env)`, `call(env, method, path, { json, cookie, orgId, formData, cf, … })`,
  `loginAs(env, email, { role, plan })` and `insertCode(env, …)`. It also polyfills `caches.default`.

### Windows notes

Windows cannot start executables whose full path is longer than 260 characters. This happens in deeply nested
folders, and neither esbuild, workerd nor workerd's SQLite work there. Cloning the repo to a short path such as
`C:\dev\qrforge` avoids the problem. For deep paths, `scripts/long-paths.mjs` works around it automatically:

- the root `postinstall` moves native binary packages into `.nb/` and leaves junctions in their place;
- `npm run dev` and `db:migrate:local` put the local wrangler state in `%LOCALAPPDATA%\qrforge\wrangler-state`;
- the worker tests point Miniflare at a short copy of `workerd.exe`.

Node itself also misreads `package.json` files whose path is 260+ characters when it resolves a package's own
`imports` (`#…` specifiers). Astro 7's `@astrojs/internal-helpers` uses one (`#shiki-engine`), so the lockfile keeps
it hoisted at the root `node_modules`. If `astro build` ever fails with `ERR_PACKAGE_IMPORT_NOT_DEFINED` after a
dependency change, run `npx -y npm@11.20.0 dedupe` (then `node scripts/long-paths.mjs --fix-bins`).

The root `package.json` sets `allowScripts` to false for esbuild, workerd and sharp. With npm 11.20 and later, those
packages' optional post-install checks are skipped, because they fail in deep paths. The binaries themselves come
from the platform packages.

---

## Environment variables

### Worker (`apps/worker/wrangler.jsonc` vars + secrets)

In development, `.dev.vars` overrides `vars`. In production, set secrets with
`npx wrangler secret put NAME --env production` (run it in `apps/worker`).

| Name                                                         | Kind                 | Purpose                                                                                                        |
| ------------------------------------------------------------ | -------------------- | -------------------------------------------------------------------------------------------------------------- |
| `ENVIRONMENT`                                                | var                  | `development` or `production`. Development returns sign-in links in API responses; never use it in production. |
| `APP_URL`                                                    | var                  | Web origin (dev `http://localhost:4321`). Used for CORS and redirects.                                         |
| `API_URL`                                                    | var                  | API origin (dev `http://localhost:8787`)                                                                       |
| `SHORT_URL`                                                  | var                  | Short-link origin (dev `http://localhost:8787`, prod `https://q.<domain>`)                                     |
| `COOKIE_DOMAIN`                                              | var                  | Optional cookie `Domain`, e.g. `.qrforge.example`. Empty means host-only. Choose it before launch (see below). |
| `EMAIL_FROM`                                                 | var                  | `QRForge <hello@qrforge.example>` (must be a Resend-verified domain)                                           |
| `SUPPORT_EMAIL`                                              | var                  | Receives support tickets; reply-to of emails                                                                   |
| `CUSTOM_DOMAIN_TARGET`                                       | var                  | CNAME target for customer domains, e.g. `domains.qrforge.example`                                              |
| `POLAR_SERVER`                                               | var                  | `sandbox` or `production`                                                                                      |
| `EMAIL_DAILY_LIMIT`                                          | var                  | Emails per UTC day (default 90, under Resend's free 100/day). Raise it on a paid Resend plan.                  |
| `FILES_PUBLIC_URL`                                           | var                  | Optional R2 custom domain for landing-page assets. **Caveat:** expired workspaces' files stay reachable through it until deletion; leave unset unless needed (see below) |
| `EXPORT_ROWS_PER_REQUEST`                                    | var                  | CSV export rows per response (default 2500, safe for 10 ms CPU; up to 100000 on Workers Paid)                  |
| `CRON_EXPIRY_EMAILS_PER_RUN` / `CRON_TRIAL_EMAILS_PER_RUN`   | var                  | Daily cron email caps: expiry emails (default 15, sent first) and trial reminders (default 10)                 |
| `WIPE_ROW_WRITES_PER_RUN`                                    | var                  | D1 rows (index entries included) the retention wipe may write per daily run (default 20000; raise on Workers Paid) |
| `SESSION_SECRET`                                             | secret, **required** | 32+ random bytes (hex); signs cookies and hashes visitors                                                      |
| `RESEND_API_KEY`                                             | secret               | Email sending. Without it, emails are logged to the console.                                                   |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`                  | secret               | Google sign-in. The button is hidden when these are missing.                                                   |
| `POLAR_ACCESS_TOKEN` / `POLAR_WEBHOOK_SECRET`                | secret               | Billing                                                                                                        |
| `POLAR_PRODUCT_{STARTER,ADVANCED,PROFESSIONAL}_{MONTH,YEAR}` | secret               | Polar product ids for each plan and interval                                                                   |
| `SAFE_BROWSING_API_KEY`                                      | secret               | Google Safe Browsing checks for destination URLs                                                               |
| `CF_API_TOKEN` / `CF_ZONE_ID`                                | secret               | Cloudflare for SaaS custom hostnames; with the **Cache Purge** permission also used to purge taken-down files   |
| `TURNSTILE_SECRET_KEY`                                       | secret               | Cloudflare Turnstile: when set, magic-link and anonymous support forms must send a Turnstile token              |
| `ADMIN_EMAILS`                                               | secret               | Comma-separated staff emails                                                                                   |
| `SENTRY_DSN`                                                 | secret               | Error reporting. Sentry is only wired in when this is set.                                                     |

Bindings: `DB` (D1 `qrforge`), `FILES` (R2 `qrforge-files`), `RL_AUTH` (5/60 s), `RL_PUBLIC` (30/60 s), `RL_SCAN`
(20/60 s: scans *recorded* per code and client — redirects are never throttled) and `RL_UNLOCK` (20/60 s: password
attempts per code from any IP). If a rate-limit binding is missing, requests are not limited. These bindings count per
Cloudflare location and per minute only; daily caps (sign-in emails per client, tickets per client, invitations per
workspace, screenshot bytes, the email budget) are D1 counters in `rate_daily`.

### Web (`apps/web`, build time)

| Name                                         | Default                   | Purpose                                                             |
| -------------------------------------------- | ------------------------- | ------------------------------------------------------------------- |
| `PUBLIC_API_URL`                             | `http://localhost:8787`   | API + file origin used by the site and the app                      |
| `PUBLIC_SITE_URL`                            | `https://qrforge.example` | Canonical URL (sitemap, OG tags)                                    |
| `PUBLIC_SHORT_URL`                           | = `PUBLIC_API_URL`        | Short-link origin shown in the UI when the API doesn't return one   |
| `PUBLIC_POSTHOG_KEY` / `PUBLIC_POSTHOG_HOST` | empty                     | Optional PostHog. It keeps data in memory only and sets no cookies. |
| `PUBLIC_STATUS_URL`                          | empty                     | Optional status page, linked from /help/contact when set            |
| `PUBLIC_TURNSTILE_SITE_KEY`                  | empty                     | Optional Cloudflare Turnstile site key: the sign-in and contact forms show the "I am human" check (pair it with the worker's `TURNSTILE_SECRET_KEY`; set both or neither) |

---

## Deployment (production)

The example below uses `qrforge.example`. Replace it with your domain everywhere, including `packages/shared/src/brand.ts`
and `env.production` in `apps/worker/wrangler.jsonc`.

### 1. DNS: move the domain to Cloudflare, keep it registered at Hostinger

1. Add the domain to Cloudflare (Free plan). At Hostinger, change the nameservers to the two Cloudflare nameservers.
2. In Cloudflare DNS:
   - `@` and `www`: **A** records to your Hostinger server IP (hPanel → Hosting → Details), **proxied**.
   - **MX** records: keep your Hostinger mail records (DNS only).
   - Resend: add the DKIM/SPF records Resend shows for your domain (step 5).
   - `api` and `q` are created automatically as Worker custom domains in step 2.
3. SSL/TLS mode **Full**. Hostinger provides its own certificate.

### 2. Cloudflare resources and the worker

```bash
cd apps/worker
npx wrangler login
npx wrangler d1 create qrforge              # copy database_id into env.production.d1_databases in wrangler.jsonc
npx wrangler r2 bucket create qrforge-files
npx wrangler d1 migrations apply qrforge --remote --env production
npx wrangler secret put SESSION_SECRET --env production
npx wrangler secret put ADMIN_EMAILS --env production
# …plus RESEND_API_KEY, POLAR_*, GOOGLE_*, SAFE_BROWSING_API_KEY, CF_*, SENTRY_DSN as needed
npx wrangler deploy --env production
```

`env.production.routes` in `wrangler.jsonc` attaches `api.<domain>` and `q.<domain>` as Worker custom domains.
Check `env.production.vars` (APP_URL, API_URL, SHORT_URL, EMAIL_FROM, …). Setting `COOKIE_DOMAIN` is optional
because the cookie is sent to `api.<domain>` host-only. Trade-off: with it empty, the dashboard's live landing-page
preview (`q.<domain>/<slug>?preview=1` in an iframe) cannot see the session, so members see exactly what visitors see
(password or paused page instead of the content). Setting `COOKIE_DOMAIN=.<domain>` enables the member preview but
also sends the (HttpOnly) session cookie to the short-link host and to the Hostinger site.

**Decide on `COOKIE_DOMAIN` before launch.** A host-only cookie and a `Domain=` cookie with the same name are two
cookies to the browser. After a change, browsers still hold the old variant for up to 30 days; the worker copes (it
tries every `qf_session` value, clears both variants on logout and failed lookups, and moves a live session onto the
current variant), but users may be signed out once. Changing it back and forth is not supported.

**Custom domains for customers (Professional)** — Cloudflare for SaaS runs this worker for *every* hostname of the
zone, so the recipe has four parts; do them together:

1. Enable _Cloudflare for SaaS_ on the zone and create the fallback origin `domains.<domain>` (proxied, e.g. an AAAA
   `100::` record). `CUSTOM_DOMAIN_TARGET` is that hostname.
2. Add the zone route `*/*` → this worker (Workers Routes).
3. **Also add** the zone routes `<domain>/*` and `www.<domain>/*` with **Worker: None** (more specific routes win), so
   the Hostinger site never reaches the worker. `api.` and `q.` are Worker Custom Domains and take precedence anyway.
   As a safety net the worker itself hands requests for the `APP_URL` host (and its `www.`) back to the origin, and
   passes `/.well-known/acme-challenge/*`, `/.well-known/pki-validation/*` and
   `/.well-known/cf-custom-hostname-challenge/*` on customer hostnames through untouched (HTTP certificate validation).
4. Set the `CF_API_TOKEN` (Zone → SSL and Certificates → Edit, Custom Hostnames; add Zone → Cache Purge for file
   takedowns) and `CF_ZONE_ID` secrets.

Routes and deploys: with today's `wrangler.jsonc` (only Custom Domains listed) `wrangler deploy` leaves the dashboard
route `*/*` alone. You may instead version it in `env.production.routes` (a commented example is there) — but as soon
as any plain route is listed, `wrangler deploy` replaces **all** of this worker's zone routes with the list, so from
then on never rely on dashboard-only routes for this worker. (The "Worker: None" routes belong to no worker and are
not touched.)

Customers add two DNS records, both shown in the dashboard: the CNAME from their hostname to `CUSTOM_DOMAIN_TARGET`,
and the ownership TXT record `_qrforge-verify.<hostname>` = `qrforge-verify=<token>` (a new token per claim). A
domain only becomes active once that TXT record has been seen, so a CNAME left dangling by a former customer cannot
be claimed by another workspace; claims that never prove ownership are released after 7 days. When a customer removes a
domain, tell them to delete the CNAME too.

**Serving uploads from R2 directly (optional — leave it off unless Worker requests for assets become a problem):** every
logo, photo, PDF or audio file on a landing page is otherwise a Worker request (Worker responses are not CDN-cached; the
worker only keeps a per-location copy to save R2 reads).

> **Caveat — expired workspaces:** the R2 custom domain never reaches the worker, so it cannot apply the plan-expiry
> rules. When a workspace's plan ends, its files stop being served through `API_URL/f/…` (410) and its landing pages
> show the expired page, but anyone who has a direct `files.<domain>/o/<orgId>/…` link (bookmarked, shared, or copied
> from a landing page earlier) can still download the file until the retention wipe deletes it (up to 365 days, plus
> up to a day of edge cache after that). Enable it only if bandwidth / request volume really requires it, and keep the
> Terms and Privacy wording that files are "no longer served through QRForge links; copies already downloaded or
> cached may remain".

To enable it, connect a custom domain to the bucket (R2 → qrforge-files → Settings → Custom Domains, e.g.
`files.<domain>`), then on the zone:

- Cache Rule for `files.<domain>`: eligible for cache, edge TTL 1 day (a takedown converges within a day even without
  the purge API);
- WAF custom rule: block `files.<domain>` requests whose path does not start with `/o/` (`t/` are ticket
  screenshots, `q/` quarantined files);
- Response Header Transform Rule for `files.<domain>`: `X-Content-Type-Options: nosniff`, and for SVG/XML responses
  `Content-Security-Policy: default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox`;

and set `FILES_PUBLIC_URL=https://files.<domain>`. "Download" buttons keep using `API_URL/f/…?dl=<name>` (a real
attachment download).

### 3. Billing with Polar.sh

1. Create an organization at polar.sh. Use sandbox.polar.sh first, with `POLAR_SERVER=sandbox`.
2. Create an access token and store it with `wrangler secret put POLAR_ACCESS_TOKEN --env production`.
3. Run `POLAR_ACCESS_TOKEN=… POLAR_SERVER=production node apps/worker/scripts/polar-setup.mjs`. It creates the six
   recurring products (prices from `packages/shared/src/plans.ts`, no trial) and prints the `POLAR_PRODUCT_*` lines.
   Store each one as a secret.
4. Add a webhook endpoint at `https://api.<domain>/api/webhooks/polar` for the `subscription.*` events. Store its
   secret as `POLAR_WEBHOOK_SECRET`. Alert on log lines starting with `[polar] ALERT orphan subscription` (a paying
   subscription whose workspace no longer exists: the worker revokes it; refund the customer) and `[cron] ALERT`
   (expiry emails that can't be delivered or are backing up).

Account deletion (`DELETE /api/me`) revokes the renewing subscriptions of the workspaces it deletes
(`DELETE /v1/subscriptions/{id}` at Polar) before anything is removed; if Polar can't be reached the API answers 502
and deletes nothing. Workspaces that still have other members are not deleted: ownership moves to the
longest-standing admin (else member) and their subscription keeps running. `GET /api/me/deletion-preview` tells the
Settings dialog exactly what will happen — including, per handed-over workspace, whether its plan has ended
(`planEnded`, then it stays locked and is deleted after `dataKeptUntil`). The deleted workspaces' short links are
retired for good. Without `POLAR_ACCESS_TOKEN` (local development) no Polar call is made.

### 4. Website + dashboard on Hostinger

```bash
PUBLIC_API_URL=https://api.qrforge.example PUBLIC_SITE_URL=https://qrforge.example npm run build -w @qrforge/web
```

Upload the **contents** of `apps/web/dist/` to `public_html/`. The build generates `dist/.htaccess`
(`apps/web/src/pages/[htaccess].ts`, so its Content-Security-Policy names this build's `PUBLIC_API_URL`,
`PUBLIC_SHORT_URL` and PostHog host). It handles the HTTPS redirect, the `/app/*` SPA fallback, caching and security
headers. Many FTP clients hide dot-files: make sure `.htaccess` is uploaded too.

### 5. Email (Resend)

Add and verify your domain in Resend (DKIM/SPF DNS records in Cloudflare), create an API key and store it as
`RESEND_API_KEY`. `EMAIL_FROM` must use the verified domain.

Resend's free plan allows **100 emails per day** (3,000 per month). The worker keeps its own daily budget
(`EMAIL_DAILY_LIMIT`, default 90) so the provider quota is never hit: welcome mails, ticket auto-replies, support
notifications and the expiry emails stop at 55 % of it, invitations, staff replies and the trial reminder at 80 %, and sign-in links may use
all of it. When the budget is used up the API answers 503 and logs `[email] ALERT daily email budget reached`. Tickets
still reach the admin area when their notification email is skipped. Once real volume approaches the cap, move to a
paid Resend plan and raise `EMAIL_DAILY_LIMIT`.

**Bot protection (recommended in production):** create a Cloudflare Turnstile widget (free) for your site's hostname,
store its secret as `TURNSTILE_SECRET_KEY` and give the web build the site key as `PUBLIC_TURNSTILE_SITE_KEY`
(the generated `.htaccess` CSP then allows `https://challenges.cloudflare.com`). Set both or neither: a secret without
the site key makes every sign-in request fail. The magic-link form and the public
contact form must then send the widget token (`turnstileToken`, or the widget's own `cf-turnstile-response` form
field); signed-in users' tickets don't need it. Leave it unset during development.

### 6. Google sign-in (optional)

Create an OAuth client in Google Cloud Console → Credentials → _Web application_. Set the authorized redirect URI to
`https://api.<domain>/api/auth/google/callback`. Store `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` as secrets.

### 7. Continuous integration and deployment (GitHub Actions)

- `.github/workflows/ci.yml` runs on every pull request and every push to `main`: `npm ci`, typecheck, lint, tests,
  build (the worker build is `wrangler deploy --dry-run`, so it needs no Cloudflare account) and
  `npm audit --omit=dev --audit-level=high`.
- `.github/workflows/codeql.yml` runs CodeQL (JavaScript/TypeScript and the workflow files) on pushes to `main`, pull
  requests, once a week and on demand. While a repository is private its results are not uploaded (code scanning needs
  a public repository on GitHub's free plan); once it is public they appear under **Security → Code scanning**.
- `.github/workflows/deploy.yml` deploys `main`: it repeats typecheck and tests, then
  1. applies D1 migrations and deploys the worker with `cloudflare/wrangler-action@v4`;
  2. builds the site and uploads `apps/web/dist/` to `public_html/` with `SamKirkland/FTP-Deploy-Action@v4.4.0`.

**Deploys are off by default**, so forks and clones never run (or fail) them. To deploy on every push to `main`, add
the repository variable `DEPLOY_ENABLED` with the value `true` (Settings → Secrets and variables → Actions →
Variables). With or without it, you can deploy `main` by hand: **Actions → Deploy → Run workflow**.

It needs these settings:

- **Secrets:** `CLOUDFLARE_API_TOKEN` (permissions: Workers Scripts edit, D1 edit, Workers Routes edit, Account
  Settings read), `CLOUDFLARE_ACCOUNT_ID`, `FTP_SERVER`, `FTP_USERNAME` and `FTP_PASSWORD` (hPanel → Files → FTP
  Accounts on Hostinger).
- **Variables:** `DEPLOY_ENABLED` (`true` = deploy on every push to `main`), `PUBLIC_API_URL`, `PUBLIC_SITE_URL`, plus
  optional `PUBLIC_SHORT_URL`, `PUBLIC_POSTHOG_KEY`, `PUBLIC_POSTHOG_HOST`, `PUBLIC_STATUS_URL`,
  `PUBLIC_TURNSTILE_SITE_KEY` and `FTP_PROTOCOL` (`ftps` if your plan supports it).

## Monthly cost

| Item                                                        | Cost at launch                   | When it grows                                                              |
| ----------------------------------------------------------- | -------------------------------- | -------------------------------------------------------------------------- |
| Hostinger shared hosting (site + app)                       | your existing plan               | —                                                                          |
| Domain                                                      | your existing registration       | —                                                                          |
| Cloudflare DNS, Workers Free (100k requests/day, 10 ms CPU) | $0                               | **Workers Paid $5/mo** (see capacity below) — usually D1 writes come first    |
| D1 (5 GB, 5M reads/day, 100k writes/day) / R2 (10 GB)       | $0                               | D1 and R2 are pay-as-you-go beyond the free tier                           |
| Workers Cache API (redirect cache), Rate Limiting           | $0                               | —                                                                          |
| Resend (100 emails/day, 3,000/month)                        | $0                               | $20/mo for 50k emails (raise `EMAIL_DAILY_LIMIT`)                          |
| Polar.sh                                                    | $0 fixed                         | 5 % + 50¢ per sale on the free tier (Pro: $20/mo, 3.8 % + 40¢); +1.5 % on non-US cards; payout fees |
| Pagefind (help search), Sentry / PostHog free tiers         | $0                               | —                                                                          |
| **Total**                                                   | **$0 beyond Hostinger + domain** | first paid step: Workers Paid **$5/mo**                                    |

### Free-tier capacity (what runs out first)

On Workers Free a D1 daily limit is a hard stop: once the account passes 100k row writes or 5M row reads in a UTC day,
**every** query fails until 00:00 UTC. Scans keep redirecting from the last known copy of each code (kept 24 h per
location), but sign-in, the dashboard and scan recording fail. Plan for Workers Paid ($5/mo: 50M D1 writes and 25B
reads per month included, 30 s CPU) before you get close:

| Resource (Free, per day)       | Main consumer                                              | Roughly lasts for                                   |
| ------------------------------ | ---------------------------------------------------------- | --------------------------------------------------- |
| D1 writes (100k)               | each recorded scan = 6 row writes (7 on a month's first); the retention wipe up to `WIPE_ROW_WRITES_PER_RUN` (20k) per day | **~15k recorded scans/day** for the whole platform |
| D1 reads (5M)                  | analytics (past days read the daily rollups, ~2 rows per code and day; today reads raw scans) | many thousands of dashboard views |
| Worker requests (100k)         | scan + 1 per landing-page asset loaded through `/f/`       | ~100k redirects, fewer for image-heavy pages (`FILES_PUBLIC_URL` helps; mind its caveat) |
| Emails (Resend free: 100)      | sign-in links, invites, support                             | `EMAIL_DAILY_LIMIT` (90)                            |

Recommended at launch: a free Cloudflare WAF rate-limiting rule on `q.<domain>` (e.g. 60 requests per 10 s per IP),
so a scripted flood doesn't even reach the worker. Recording is already throttled per code and client (`RL_SCAN`),
and an R2 lifecycle rule that deletes `t/` objects after 180 days is a cheap backstop for ticket screenshots.

---

## Troubleshooting

- **`/api/me` returns 401 in the app:** check that the worker is running on :8787 and that `.dev.vars` exists with a
  `SESSION_SECRET`. Then sign in again.
- **CORS errors:** `APP_URL` must match the web origin exactly. In development, every `localhost` origin is allowed.
- **Every dashboard call answers 402 `plan_expired` (lock screen) locally:** the workspace's 7-day trial ran out.
  Sign in as an `ADMIN_EMAILS` address and give it a plan override or a new trial end in Admin → Workspaces (or run
  `node scripts/seed-demo.mjs` as that admin).
- **`[cron] ALERT expiry notices cannot be delivered`:** production has no `RESEND_API_KEY`. No expiry email is
  recorded as sent and nothing is deleted until one can be delivered. `[cron] ALERT expiry notice backlog: N …` means
  more were due than `CRON_EXPIRY_EMAILS_PER_RUN` (or sends failed); raise the cap or check Resend.
- **`[polar] ALERT orphan subscription: …`:** Polar reported a paying subscription for a workspace that no longer
  exists. The worker revoked it (or says why it could not); check whether the customer was charged and refund them.
- **`spawn … ENOENT` or `SQLITE_CANTOPEN` on Windows:** the checkout path is too long. See
  [Windows notes](#windows-notes).
- **Local database reset:** delete `apps/worker/.wrangler/state`, or on Windows with a deep path
  `%LOCALAPPDATA%\qrforge\wrangler-state`. Then run `npm run db:migrate:local` again.
- **"That sign-in could not be confirmed" after pressing Sign in:** the POST to `/api/auth/verify` arrived without an
  `Origin`/`Referer` of `API_URL`. Check that `API_URL` matches the host in the emailed link, and that no proxy strips
  those headers.
- **Icons:** `public/favicon.ico` (16 + 32 px) and `apple-touch-icon.png` (180 px) are generated from
  `public/favicon.svg` with `node apps/web/scripts/generate-images.mjs favicon` and committed.
