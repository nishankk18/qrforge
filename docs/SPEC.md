# QRForge — build specification (source of truth)

QRForge is a working name for a QR-code SaaS (like qr-code-generator.com). The brand name, domain and support email live in
ONE file (`packages/shared/src/brand.ts`) so they can be changed later. Visual mockups are in `docs/design/*.dc.html`
(HTML with inline styles — read them for layout, copy and exact colors).

Goals: **lowest possible monthly cost** (runs on free tiers), Polar.sh billing, the static website on the owner's existing
**Hostinger** shared hosting, everything else on the **Cloudflare free tier**.

---------------------------------------------------------------------------------------------------------------------
## 1. Stack & topology

| Piece | Tech | Where |
|---|---|---|
| Marketing site, help center, legal pages | **Astro 7** static output (`apps/web`, `compressHTML: true`), Tailwind v4 | Hostinger (FTP upload of `apps/web/dist`) |
| Dashboard app | **React 19 SPA** mounted at `/app/*` inside the Astro site (`client:only="react"`), react-router 7 (library mode, `basename="/app"`), TanStack Query 5 | Hostinger (same upload) |
| API + scan redirects + hosted landing pages | **Hono 4** on **Cloudflare Workers** (`apps/worker`) | Cloudflare Workers free |
| Database | **Cloudflare D1** (binding `DB`) — schema in `apps/worker/migrations/0001_init.sql` | free 5 GB |
| Files (logos, PDFs, images, MP3, ticket screenshots) | **R2** (binding `FILES`), served by the worker at `GET /f/:key` | free 10 GB, no egress |
| Redirect cache | **Workers Cache API** (`caches.default`), 60 s TTL per colo. NO KV (KV free tier = only 1k writes/day) | free |
| Email | **Resend** HTTP API via `fetch` (no SDK) | free 3k/mo |
| Billing | **Polar.sh** HTTP API via `fetch` (no SDK) + Standard-Webhooks signature check | 5 % + 50¢ per sale on the free tier (Pro $20/mo → 3.8 % + 40¢), +1.5 % non-US cards |
| Rate limiting | Workers Rate Limiting bindings (`RL_AUTH`, `RL_PUBLIC`) with graceful no-op fallback if binding missing | free |
| Help search | **Pagefind** (static index built after `astro build`) | free |
| Optional | PostHog (web, only if `PUBLIC_POSTHOG_KEY` set, `persistence:'memory'`, no cookies); Sentry (`@sentry/cloudflare` in worker only if `SENTRY_DSN` set) | free tiers |

Hostnames (production example `qrforge.example`):
- `https://qrforge.example` (+ `www`) → Hostinger: marketing + `/help` + `/app` SPA
- `https://api.qrforge.example` → Worker (`/api/*`, `/f/*`)
- `https://q.qrforge.example` → Worker (short links `/:slug`, landing pages)
- Customer custom domains (Professional) → same Worker via Cloudflare for SaaS custom hostnames.
The worker is ONE script; it routes by path: `/api/*`, `/f/*`, `/health` everywhere; everything else = scan handling.

Dev: web `http://localhost:4321`, worker `http://localhost:8787` (both API and short links). In dev `APP_URL=http://localhost:4321`,
`API_URL=SHORT_URL=http://localhost:8787`.

Workers FREE plan = **10 ms CPU per request**. Therefore: no password hashing (auth is passwordless), no heavy libs on
hot paths, landing pages rendered with plain template strings (no React/JSX on the worker), scan recording done in
`ctx.waitUntil`.

---------------------------------------------------------------------------------------------------------------------
## 2. Repository layout

npm workspaces (pnpm is not installed). Root `package.json` workspaces: `["apps/*","packages/*"]`. TypeScript 5.x strict.
All packages are ESM (`"type":"module"`).

```
package.json                root scripts: dev, build, typecheck, lint, test, db:migrate:local
tsconfig.base.json
docs/SPEC.md, docs/design/*  (this file + mockups)
packages/shared/            @qrforge/shared   — brand, plans, QR types + content schemas, design schema, API contracts (zod v4), utils
packages/qr/                @qrforge/qr       — QR matrix + SVG/EPS renderer (pure TS, runs in browser & worker)
apps/worker/                @qrforge/worker   — Hono API, scan path, landing pages, cron, webhooks
apps/web/                   @qrforge/web      — Astro site + React SPA
.github/workflows/          ci.yml (typecheck, lint, test, build, audit), codeql.yml, deploy.yml (opt-in deploy)
```

Imports: `@qrforge/shared` and `@qrforge/qr` are consumed as TS source (package.json `"exports": {".": "./src/index.ts"}` and
subpath exports like `"./api": "./src/api/index.ts"`). No build step for packages.

---------------------------------------------------------------------------------------------------------------------
## 3. Plans, trial & limits (`packages/shared/src/plans.ts`)

Prices (USD). Yearly = 20 % off.

| Plan id | Monthly | Yearly (total) | Dynamic codes | Static codes | Scans / month | Seats | Bulk rows / upload | Custom domains |
|---|---|---|---|---|---|---|---|---|
| `starter` | $9.99 | $95.88 ($7.99/mo) | 2 | 100 | 10,000 | 1 | 0 (not available) | 0 |
| `advanced` | $19.99 | $191.88 ($15.99/mo) | 50 | 1,000 | unlimited | 2 | 100 | 0 |
| `professional` | $35.99 | $347.88 ($28.99/mo) | 250 | unlimited | unlimited | 5 | 500 | 1 |

Feature flags per plan (`features`):
- `analytics`: starter `'basic'` (last 30 days, totals, countries, devices only), advanced/professional `'full'` (any range ≤ 12 months, cities, OS, browsers, hours, weekdays, unique, CSV export).
- `csvExport`: advanced, professional.
- `folders`: all plans. `templates` (saved designs + brand kit): all plans.
- `passwordExpiry` (password, expiry date, scan limit, pause schedule): advanced, professional.
- `utmPixels` (UTM builder, Meta/Google pixels on landing pages): advanced, professional.
- `smartRedirects` (geo / device / language / time-schedule / A-B split rules): professional.
- `customDomain`: professional (1 domain).
- `prioritySupport`: professional.
- `removeBranding` ("Made with QRForge" footer on landing pages hidden): advanced, professional.

**Trial**: every new org gets a **7-day no-card trial with Advanced limits** (`orgs.trial_ends_at = created_at + 7d`).
No trial on Polar products (avoids double trials). Effective plan resolution (`getEffectivePlan(org, subscriptions, now)`):
1. `org.plan_override` if set → that plan, source `'override'`.
2. a subscription with status in `active | trialing | past_due` (past_due = grace) → its plan, source `'subscription'`.
   A `canceled` subscription whose `current_period_end > now` still counts (cancel at period end).
3. `trial_ends_at > now` → `advanced` limits, source `'trial'`.
4. otherwise → `'none'` (**expired**, see "Expiry & data retention" below): everything stops — every dynamic code shows
   the "expired" page, the workspace's files are not served, the dashboard is locked. Static codes keep working forever
   (their content is in the printed pattern; nobody can switch them off).

**Expiry & data retention** (product rules of 2026-09-27). EXPIRED = effective plan `'none'` (trial ended without paying,
or the subscription ended / was revoked / unpaid). An admin `plan_override` or a subscription that is active, trialing,
past_due or canceled-but-inside-its-paid-period is NOT expired. When expired:
- **Codes:** every dynamic code — redirects AND hosted landing pages, `contact.vcf` / `event.ics` downloads, feedback posts,
  password unlocks, owner previews (`?preview=1`, no member bypass) — shows the expired page: title "This QR code has
  expired", a line for scanners, and "Is this your code? Renew your plan to switch it back on." linking to
  `APP_URL/app/billing`; HTTP 410, noindex, strict CSP; no scan is recorded. User-paused codes keep the paused page (503).
- **Files:** `GET|HEAD /f/o/<orgId>/…` → 410 (checked before the per-colo file cache, so at most the 60 s plan cache TTL).
  A cached plan is re-checked against its own dates (`planLapsed`: trial past its end, canceled subscription past its
  period) — a fresh copy then falls through to D1, a stale D1-outage copy counts as ended. Files served through the
  optional R2 custom domain `FILES_PUBLIC_URL` bypass the worker and stay reachable by direct link until the wipe
  (caveat in docs/SELF_HOSTING.md; leave it off unless needed).
- **API:** every workspace-scoped endpoint → 402 `{error:{code:'plan_expired', message:PLAN_EXPIRED_MESSAGE}}` except the
  allowlist `EXPIRED_WORKSPACE_ALLOWED_API` (`packages/shared/src/api/me.ts`): `GET|PATCH|DELETE /me`, `GET /me/deletion-preview`,
  `GET /me/export`, `POST /me/join-notices/dismiss`, `/auth/*`, `GET /billing`, `POST /billing/checkout`, `POST /billing/portal`,
  `/support/*`, `GET /team`, `DELETE /team/members/<own id>` (leaving), `POST /invites/accept`. `/admin/*` is never locked.
  Default-deny: `requireOrg(role)` locks, a route opts in with `requireOrg(role, { allowExpired })`.
- **App:** full-screen "Your plan has ended" lock screen everywhere except Billing, Settings (Profile + Privacy & data),
  Support, Invite and Admin (for admins).
- **Retention:** the data is kept `DATA_RETENTION_AFTER_EXPIRY_DAYS` = 365 days after `orgs.expired_at` (recorded by the
  daily cron: trial end or last period end, backdated ≤ 30 days — then flagged as an estimate, `expired_at_exact` = 0;
  cleared when access returns — immediately by the Polar webhook and admin changes). **Dates are UTC calendar days**
  (review of 2026-09-28): the data is kept until the END of its *last day kept* = `dataKeptUntilDay(expiredAt,
  promised)` — the UTC day on which the 365 days run out, or a later day already promised in a deletion email
  (`orgs.data_kept_until`, never lowered); the cron may delete from the next UTC day on. Renewing before then restores
  everything with the same short links. Owners + admins are emailed "plan ended", "deleted in 30 days" and "deleted in
  7 days" (30 and 7 days before the last day kept; `orgs.expiry_notice` 0→1→2→3, each once), each stating "Your data is
  kept until the end of <date> (UTC). Renew before then to keep everything.", "ended on <date> (UTC)" only when
  `expired_at_exact`, links `APP_URL/app/billing?org=<orgId>` and `APP_URL/app/settings?tab=privacy&org=<orgId>`, what
  the export holds and who can get it, and that member-only accounts are deleted too. A late final warning promises at
  least 7 full days. Claim ≠ delivery: `expiry_notice_claimed_at` (claim, released after an hour if the run died),
  `expiry_notice` / `final_notice_sent_at` only after a real delivery (production without `RESEND_API_KEY` → nothing
  delivered, `[cron] ALERT …`). Own email cap per run (`CRON_EXPIRY_EMAILS_PER_RUN`, 15), sent before the trial
  reminders (`CRON_TRIAL_EMAILS_PER_RUN`, 10); the backlog is logged. The cron deletes a workspace only when (checked in
  the candidate query, in code and inside every deleting statement) its last day kept is over, it is still without a
  plan / override / access-granting subscription, the final warning was delivered ≥ 1 day earlier, and no checkout or
  billing portal was opened in the last 24 h (`orgs.checkout_started_at`); renewing Polar subscriptions are re-read at
  Polar (skip if active again) and revoked; rows go within a per-run D1 row-write budget (`WIPE_ROW_WRITES_PER_RUN`,
  20,000 incl. index entries): scans, rollups, feedback, usage in bounded guarded chunks over several runs (the
  workspace stays locked; a renewal stops it), then codes (slugs RETIRED for good in `retired_slugs`), folders,
  templates, domains, subscriptions, invites, memberships and the org in one guarded batch; then R2 `o/<orgId>/` +
  `q/<orgId>/`, custom hostnames, ticket screenshots, and the accounts left without any workspace (not staff) with their
  sessions, tokens and tickets. `PlanInfo.expiredAt` / `expiredAtExact` / `dataKeptUntil` / `dataDeletionAt` (null /
  false unless plan `'none'`) expose the dates.
- **Retired slugs:** every path that deletes a dynamic code for good (retention wipe, trash purge, permanent delete,
  account deletion) inserts its slug into `retired_slugs` in the same batch; `isSlugAvailable`, `findTakenSlugs` and the
  slug generators treat retired slugs as taken forever, so a deleted business's printed codes can't be taken over.

Limits are enforced on create/update/restore/duplicate/bulk (dynamic & static counts exclude trashed codes), invites (seats
incl. pending invites), domain add. Over-limit → HTTP 402 `{error:{code:'plan_limit', message, limit:'dynamicCodes'|...}}`.
**Scan limits never break printed codes**: when a Starter org passes 10k scans in a month, redirects keep working, we stop
recording scan details (still increment `usage_monthly`) and the dashboard shows an upgrade banner.
Downgrade with more codes than allowed: existing codes keep working; creating more is blocked until under the limit.

---------------------------------------------------------------------------------------------------------------------
## 4. QR types (`packages/shared/src/qr-types.ts`)

20 types. `modes` = allowed modes for NEW codes; `hosted` = dynamic version renders a landing page (else dynamic = HTTP
redirect). Since 2026-09-27 every type that opens a link (url, email, sms, phone, location, whatsapp) is **dynamic-only**
(`LEGACY_STATIC_TYPE_IDS`): new static codes of them are rejected (400 `validation`, `fields.mode` = `modeProblem()`, also in
bulk rows and when duplicating); existing static rows keep working, list, open, edit and download. Static remains for
wifi (static-only), vcard, event and text (both).

| id | label | modes | hosted | content (zod) |
|---|---|---|---|---|
| `url` | Website URL | dynamic | no | `{url}` (http/https only) |
| `vcard` | vCard | static, dynamic | yes | `{firstName,lastName?,org?,title?,phones:[{label,number}],emails:[..],website?,address?{street,city,region,postcode,country},note?,photoKey?}` |
| `pdf` | PDF | dynamic | yes | `{fileKey,fileName,title?,description?,buttonLabel?}` |
| `menu` | Menu | dynamic | yes | `{businessName,title?,hours?,sections:[{name,items:[{name,description?,price?,tags?}]}],phone?,mapsUrl?,currency?}` |
| `links` | Link list | dynamic | yes | `{title,bio?,avatarKey?,links:[{label,url}]}` |
| `wifi` | WiFi | static | – | `{ssid,password?,encryption:'WPA'|'WEP'|'nopass',hidden?}` |
| `social` | Social media | dynamic | yes | `{title,bio?,avatarKey?,profiles:[{network,url}]}` |
| `appstore` | App stores | dynamic | yes | `{appName,iosUrl?,androidUrl?,fallbackUrl?}` (redirect by OS; page if unknown) |
| `images` | Images | dynamic | yes | `{title,description?,imageKeys:string[]}` |
| `video` | Video | dynamic | yes | `{title,description?,videoUrl?(YouTube/Vimeo),fileKey?}` |
| `mp3` | MP3 | dynamic | yes | `{title,artist?,fileKey,coverKey?}` |
| `coupon` | Coupon | dynamic | yes | `{businessName,headline,description?,code?,expiresOn?,terms?,buttonLabel?,buttonUrl?}` |
| `event` | Event | static, dynamic | yes | `{title,start,end?,location?,description?,url?}` (+ `.ics` download) |
| `feedback` | Feedback | dynamic | yes | `{businessName,question,thankYou?,askEmail?:boolean}` |
| `email` | Email | dynamic | no | `{to,subject?,body?}` → `mailto:` |
| `sms` | SMS | dynamic | no | `{number,message?}` → `SMSTO:` (static) / `sms:` (dynamic redirect) |
| `phone` | Phone | dynamic | no | `{number}` → `tel:` |
| `text` | Text | static, dynamic | yes (dynamic shows a text page) | `{text}` |
| `location` | Location | dynamic | no | `{lat?,lng?,query?}` → `geo:` static / Google Maps URL dynamic |
| `whatsapp` | WhatsApp | dynamic | no | `{number,message?}` → `https://wa.me/…` |

Export: `QR_TYPES: Record<QrTypeId, {id,label,description,modes,hosted,icon}>`, `contentSchemas: Record<QrTypeId, ZodSchema>`,
`encodeStaticPayload(type, content): string` (WIFI:…;; MECARD/vCard 3.0, BEGIN:VEVENT, mailto:, SMSTO:, tel:, geo:, wa.me — the
link encoders stay for existing static codes), `modeProblem(type, mode)` (why a new code can't use a mode, or null),
`dynamicTargetUrl(type, content, utm?)` for non-hosted redirect types (adds UTM params to http(s) URLs only).
Files referenced by `*Key` are R2 keys served at `${API_URL}/f/<key>`.

---------------------------------------------------------------------------------------------------------------------
## 5. Design schema (`packages/shared/src/design.ts`) & renderer (`packages/qr`)

```ts
Design = {
  fg: string                      // hex, default '#17171B'
  bg: string                      // hex, default '#FFFFFF'
  transparentBg?: boolean
  gradient?: { type:'linear'|'radial', from:string, to:string, rotation:number /*deg*/ } | null
  dotStyle: 'square'|'rounded'|'dots'|'classy'|'extra-rounded'
  eyeFrameStyle: 'square'|'rounded'|'circle'
  eyeDotStyle: 'square'|'rounded'|'circle'
  eyeColor?: string | null        // null = use fg
  logo?: { key?:string, url?:string, size:number /*0.1–0.3 of QR width*/, excavate:boolean } | null
  frame: { style:'none'|'caption'|'card'|'badge', text:string /*≤24 chars*/, color:string, textColor:string }
  ecc: 'L'|'M'|'Q'|'H'            // auto-bumped to 'H' when a logo is present
  margin: number                  // quiet zone in modules, 0–8, default 4
}
DEFAULT_DESIGN = { fg:'#17171B', bg:'#FFFFFF', dotStyle:'square', eyeFrameStyle:'square', eyeDotStyle:'square',
  frame:{style:'none',text:'SCAN ME',color:'#17171B',textColor:'#FFFFFF'}, ecc:'M', margin:4 }
```
`packages/qr` API (pure TS; only dep `qrcode-generator`):
- `getMatrix(data: string, ecc: Ecc): boolean[][]`
- `renderSvg(data: string, design: Design, opts?: { size?: number /*px, default 1024*/, logoHref?: string /*data URL or URL*/ }): string` — full standalone SVG incl. frame/caption, gradient defs, logo `<image>` with excavated modules.
- `renderEps(data: string, design: Design, opts?: { sizePt?: number }): string` — vector EPS (no logo raster; logo omitted with a note in comment), gradients approximated by solid `fg`.
- `contrastRatio(a: string, b: string): number` and `scannabilityWarnings(design): string[]` (low contrast < 4:1, inverted light-on-dark, logo > 0.25 without ecc H, margin < 2, …).
Tests (vitest): render each dotStyle × eye style × logo on/off → rasterize with `@resvg/resvg-js` → decode with `jsqr` → payload
round-trips.

---------------------------------------------------------------------------------------------------------------------
## 6. Rules (dynamic code behaviour, `packages/shared/src/rules.ts`)

```ts
Rules = {
  expiresAt?: number | null          // ms; after → "expired" page            (passwordExpiry)
  scanLimit?: number | null          // after N scans → "expired" page         (passwordExpiry)
  passwordHash?: string | null       // PBKDF2-SHA256 10k iters, "pbkdf2$10000$<saltB64>$<hashB64>" (passwordExpiry)
  schedule?: { tz: string, windows: { days: number[] /*0=Sun*/, start: 'HH:MM', end: 'HH:MM', url: string }[] } | null   (smartRedirects)
  geo?: { countries: string[] /*ISO-2*/, url: string }[]          (smartRedirects)
  device?: { ios?: string, android?: string, desktop?: string }   (smartRedirects)
  lang?: { langs: string[], url: string }[]                       (smartRedirects)
  ab?: { variants: { url: string, weight: number }[] } | null     (smartRedirects)
}
```
Resolution order on scan: blocked → unavailable page (410); deleted → 404; org plan none → **expired page** ("This QR code has
expired", 410, renew link to `APP_URL/app/billing` — deliberately without `?org=`: the scanner is rarely the owner; for every route of the code — page, redirect, `contact.vcf`, `event.ics`,
feedback POST, unlock POST — and for previews too, no member bypass, nothing recorded; a code a member paused keeps the
paused page); status paused → paused page (503);
expiresAt/scanLimit → expired page (410); password → password page (unlock sets a signed cookie scoped to the slug for 12 h);
then first matching of schedule → geo → device → lang → ab → default target. Only URL-type (`url`) codes use rule URLs;
hosted types ignore geo/device/lang/ab (they always show their page) but honour expiry/password/pause.
Password hashing is the ONLY PBKDF2 use (10k iterations keeps it within the CPU budget).

---------------------------------------------------------------------------------------------------------------------
## 7. HTTP API contract (`packages/shared/src/api/*.ts`, zod v4 schemas + inferred types)

Base: `${API_URL}/api`. JSON in/out. Auth via session cookie `qf_session` (HttpOnly, Secure except dev, SameSite=Lax,
Domain=`COOKIE_DOMAIN` when set, 30-day expiry, sliding refresh when < 15 days left). CORS: allow origin `APP_URL`
with credentials. Active org chosen by header `X-Org-Id` (else the user's first membership). Every org-scoped query MUST
filter by `org_id` of the active membership (no IDOR). Role checks: viewer = read-only; editor = codes/folders/templates;
admin = + team, domains, billing; owner = + delete org, transfer.
Errors: `{ error: { code: string, message: string, limit?: string, fields?: Record<string,string> } }` with statuses 400
(`validation`), 401 (`unauthenticated`), 403 (`forbidden`), 404 (`not_found`), 402 (`plan_limit` / `plan_expired`),
409 (`conflict`), 429 (`rate_limited`), 500 (`internal`). `plan_expired` = the active workspace's plan has ended: every
workspace endpoint answers it (message `PLAN_EXPIRED_MESSAGE`) except `EXPIRED_WORKSPACE_ALLOWED_API` (§3 "Expiry & data
retention"); order in `requireOrg`: 401 → 403 not a member → 402 plan_expired → 403 role.
Lists: `{ items: T[], total: number }` with `?page=1&pageSize=25`.

Shared view models (in `packages/shared/src/api/models.ts`):
- `User { id, email, name, avatarUrl, isAdmin }`
- `OrgSummary { id, name, role }`
- `PlanInfo { plan: 'starter'|'advanced'|'professional'|'none', source: 'trial'|'subscription'|'override'|'none', trialEndsAt: number|null, limits: PlanLimits, features: PlanFeatures, subscription: { status, interval, currentPeriodEnd, cancelAtPeriodEnd } | null, expiredAt: number|null, expiredAtExact: boolean, dataKeptUntil: number|null, dataDeletionAt: number|null }` (dates only when plan is 'none': `expiredAt` = when the plan ended — the real end only when `expiredAtExact`, else an estimate; `dataDeletionAt` = when the retention runs out (`expiredAt` + 365 days, or the start of a later last day promised by email); `dataKeptUntil` = 00:00 UTC of its UTC day = the LAST day the data is kept (kept in full; deletion from the next UTC day). Show `dataKeptUntil` as a UTC date with `formatUtcDate`. `expiredAtExact`/`dataKeptUntil` are typed optional but always sent.)
- `Usage { dynamicCodes, staticCodes, scansThisMonth, seats, domains }`
- `Me { user, org: {id,name,brandDesign,onboarding}, role, orgs: OrgSummary[], plan: PlanInfo, usage: Usage }`
- `Code { id, name, type, mode, slug, shortUrl|null, domainId, folderId, content, design, status, rules (passwordHash replaced by hasPassword:boolean), utm, pixels, tags, scanCount, lastScanAt, createdAt, updatedAt, deletedAt }`
- `CodeSummary` = Code minus content/rules/pixels (keeps design for thumbnails, plus `destination: string` preview).

Endpoints (request → response):
**Auth & me** (W-AUTH)
- `POST /auth/magic-link {email, redirect?}` → `{ok:true, devLink?}` (devLink only when `ENVIRONMENT=development`). Rate limited. Always ok (no user enumeration).
- `GET /auth/verify?token=` → confirm page only (masked email + a `<form method="post">` button; strict CSP, noindex, no framing); never uses the token (email scanners). `POST /auth/verify` (form `token`, `Origin`/`Referer` must be the API origin → login-CSRF guard) → uses the token, sets cookie, 302 to `APP_URL + (redirect || '/app')`; bad/expired → 302 `APP_URL/app/login?error=link_expired`; wrong origin → `?error=link_blocked`.
- `GET /auth/google/start?redirect=` → 302 to Google (state+PKCE in short-lived signed cookie). `GET /auth/google/callback`.
- `POST /auth/logout` → `{ok}`.
- First login creates user + org "`<name or email-local>`'s workspace" (owner) with trial, and accepts any pending invite for that email.
  The personal workspace stays the default (oldest membership); workspaces joined this way are listed once in
  `Me.joinedNotices` ("You were added to … by …", acknowledge with `POST /me/join-notices/dismiss`).
- `GET /me` → `Me` (`usage.storageBytes` included). `PATCH /me {name?, marketingOptIn?}`. `DELETE /me` (deletes user; sole-owned orgs WITH other members go to the longest-standing admin, else member; sole-owned orgs without other members are deleted after their renewing Polar subscriptions are revoked — Polar failure → 502, nothing deleted). `GET /me/deletion-preview` → `{workspacesDeleted:[{id,name,codes}], workspacesTransferred:[{id,name,newOwnerEmail,planEnded,dataKeptUntil,dataDeletionAt}], subscriptionsCancelled}` (`planEnded` = that workspace's plan is 'none': it stays locked after the hand-over and is deleted after `dataKeptUntil`). `GET /me/export` → JSON download: the user, memberships and tickets, plus for every workspace where the user is owner OR admin its codes (each with `fileKeys`), folders, templates, domains, feedback responses, daily scan totals (`scansDaily: [{codeId, day, total, unique}]`), members, invites and subscriptions (no files, no secrets, no visitor hashes).
- `PATCH /org {name?, brandDesign?, onboarding?}` (admin+ for name/brand; onboarding any member).
- `GET /team` → `{members:[{userId,email,name,role,createdAt}], invites:[{id(public_id),email,role,expiresAt}], seats:{used,limit}}`
- `POST /team/invites {email, role}` → invite (emails a link `APP_URL/app/invite?token=`), `DELETE /team/invites/:id`,
  `POST /invites/accept {token}` → `{orgId}`, `PATCH /team/members/:userId {role}`, `DELETE /team/members/:userId`.
**Codes** (W-CODES)
- `GET /codes?q&folderId&type&mode&status&tag&trash=0|1&sort=updated|created|name|scans&page&pageSize` → list of CodeSummary
- `POST /codes CreateCodeInput{name,type,mode,content,design?,folderId?,rules?,utm?,pixels?,tags?,domainId?}` → Code
  (dynamic: server generates 7-char base62 slug unless `slug` supplied & allowed [Professional custom slug, 3–32 chars `[A-Za-z0-9_-]`]).
- `GET /codes/:id` → Code · `PATCH /codes/:id UpdateCodeInput` (mode/type immutable) → Code · `POST /codes/:id/duplicate` → Code
- `DELETE /codes/:id` (trash) · `POST /codes/:id/restore` · `DELETE /codes/:id?permanent=1`
- `POST /codes/bulk {rows: CreateCodeInput[]}` (≤ plan bulk limit) → `{created: Code[], errors:[{row,message}]}`
- `POST /codes/batch {ids (≤200), action:'pause'|'activate'|'move'|'trash'|'restore', folderId?}` → `{updated, errors:[{id,message}]}` (single-endpoint rules, one D1 batch)
- `GET /codes/:id/feedback?page` → list of `{rating,comment,email,createdAt}`
- `GET|POST /folders`, `PATCH|DELETE /folders/:id` (delete moves codes to no folder)
- `GET|POST /templates`, `DELETE /templates/:id`
- `POST /uploads` multipart `file` (+ `purpose: logo|pdf|image|audio|video|avatar|attachment`) → `{key, url, size, contentType}`;
  per-purpose size & MIME limits (logo/avatar/image ≤ 5 MB png/jpeg/webp/svg→ reject svg for landing images; pdf ≤ 20 MB; audio ≤ 20 MB; video ≤ 50 MB mp4).
  Keys: `o/<orgId>/<nanoid>.<ext>`. `GET /f/:key+` streams from R2 with long cache headers (public).
  Storage quota: plan limit `storageBytes` (Starter 100 MB, Advanced/trial 1 GB, Professional 5 GB) on the
  `orgs.storage_bytes` counter (402 `plan_limit` `storageBytes`); unreferenced files are deleted with their code /
  template / brand logo and by the nightly orphan sweep (files > 24 h old that nothing references).
- Safety: on create/update of any destination URL → reject `javascript:`/`data:` etc., check `blocked_domains`, and if
  `SAFE_BROWSING_API_KEY` set call Google Safe Browsing v4 `threatMatches:find`; unsafe → 400 `unsafe_url`.
**Analytics & billing** (W-BILLING)
- `GET /analytics?codeId?&from&to` → `{ total, unique, series:[{day:'YYYY-MM-DD',total,unique}], countries:[{key,count}], cities, devices, os, browsers, languages, hours:[24], weekdays:[7], topCodes:[{id,name,count}], limited: boolean /* basic plan */ }`
  (basic plan: clamp to 30 days and return only total/series/countries/devices; others empty arrays).
- `GET /analytics/export.csv?codeId?&from&to` (csvExport) → text/csv of raw scans (no visitor hash).
- `GET /billing` → `{plan: PlanInfo, prices, portalAvailable}`; `POST /billing/checkout {plan, interval}` → `{url}` (Polar
  checkout with `external_customer_id=org.id`, `customer_email`, `success_url=APP_URL/app/billing?checkout=success`,
  `metadata.org_id`); `POST /billing/portal` → `{url}` (Polar customer session). Both stamp `orgs.checkout_started_at`
  before calling Polar (the retention wipe waits 24 h after it; 404 if the workspace was deleted meanwhile).
- `POST /webhooks/polar` (public): verify Standard Webhooks signature (see §9), idempotent via `webhook_events`, handle
  `subscription.created|updated|active|canceled|uncanceled|revoked` → upsert `subscriptions` (map product id → plan/interval
  via env `POLAR_PRODUCT_*`), set `orgs.polar_customer_id`. Unknown events → 202. Workspace = existing row, else
  `metadata.org_id` ALONE when present, else `customer.external_id`. An active/trialing/past_due subscription naming a
  workspace that does not exist is revoked at Polar and logged as `[polar] ALERT orphan subscription: …` (Polar down →
  503, Polar retries; no token → alert only).
- Cron `scheduled` (daily 09:00 UTC): expiry bookkeeping (record / clear `orgs.expired_at`), expiry emails (plan ended /
  deleted in 30 days / in 7 days; own cap, first), trial reminder (2 days left; own cap), retention wipe (last day kept
  over, final warning delivered ≥ 1 day before, no checkout in 24 h; row-write budget per run), purge trash > 30 days
  (slugs retired), purge expired sessions/tokens/invites, scan rollups, delete raw scans older than 13 months,
  orphan-file sweep.
**Ops** (W-OPS)
- `GET|POST /domains {hostname}` (customDomain; creates Cloudflare custom hostname via API if `CF_API_TOKEN`+`CF_ZONE_ID`;
  else stores pending with manual instructions), `POST /domains/:id/verify` (poll CF status), `DELETE /domains/:id`.
- `POST /support/tickets` (public; multipart or JSON `{name,email,topic,codeLink?,message}` + optional `attachment` file) →
  `{id}`; rate-limited; emails SUPPORT_EMAIL + auto-reply to customer; priority `high` if the logged-in org is Professional.
  Topics: `scanning`, `design`, `billing`, `account`, `abuse`, `other`.
- `GET /support/tickets` (mine, logged in) → list; `GET /support/tickets/:id` (own, by user id or email) → `TicketDetail`;
  `POST /support/tickets/:id/messages {body}` (customer reply → reopens, emails support); `POST /support/votes {slug, helpful}` (public, rate-limited).
- Admin (user.is_admin OR email in `ADMIN_EMAILS`): `GET /admin/stats` (users, orgs, paying orgs by plan, MRR estimate,
  codes, scans 30d, open tickets, expired workspaces `expiredOrgs`, deletions due within 30 days `deletionsDue30d`),
  `GET /admin/orgs?q`, `GET /admin/orgs/:id` (both with `expiredAt` / `dataDeletionAt`), `PATCH /admin/orgs/:id {planOverride?, trialEndsAt?}`
  (access back → recorded expiry + expiry emails reset; access taken away → expiry recorded as now),
  `GET /admin/codes?q` (by slug/name/destination), `POST /admin/codes/:id/block {reason}` / `unblock`, `GET /admin/tickets?status`,
  `GET /admin/tickets/:id` (with messages), `POST /admin/tickets/:id/reply {message}` (emails customer), `PATCH /admin/tickets/:id {status}`,
  `GET|POST|DELETE /admin/blocked-domains` (POST also blocks live dynamic codes whose content/rule URLs use the host → `{…, blockedCodes}`).

Public (non-`/api`) routes (W-SCAN): `GET /:slug` (scan), `POST /:slug/unlock`, `GET /:slug/contact.vcf`, `GET /:slug/event.ics`,
`POST /:slug/feedback`, `GET /health`, `GET /` on short host → 302 to `APP_URL`. Custom-domain hosts resolve `slug` within that domain's org.

---------------------------------------------------------------------------------------------------------------------
## 8. Scan path details (W-SCAN)

1. Look up code by slug (and by host for custom domains). Use `caches.default` keyed `https://cache.internal/slug/<host>/<slug>`
   storing the JSON row (60 s). The org's effective plan is cached the same way (60 s).
2. Record scan in `ctx.waitUntil`: parse UA (tiny regex parser in `scan/ua.ts`), `request.cf.country/region/city`,
   `Accept-Language`, visitor hash (HMAC of day+ip+ua+code, first 16 hex chars), `is_unique` = no earlier scan today with same visitor & code.
   Insert into `scans` (unless Starter over monthly scan limit), upsert `usage_monthly`, `UPDATE qr_codes SET scan_count=scan_count+1, last_scan_at=?`.
   Skip recording for obvious bots/prefetchers (UA contains bot|crawler|spider|preview|facebookexternalhit|WhatsApp-link-preview? — note: WhatsApp
   in-app browser is a real scan; only skip `WhatsApp/` UA used by link previews).
3. Redirect with `302` + `Cache-Control: no-store` + `Referrer-Policy: no-referrer-when-downgrade`.
4. Landing pages: server-rendered HTML strings, mobile-first, <30 KB, inline CSS using the design tokens below, system font stack
   + optional Google Font link, strict CSP (`default-src 'self'; img-src 'self' ${API_URL} data: https:; media-src ...; frame-src https://www.youtube-nocookie.com https://player.vimeo.com; script-src 'nonce-…' + pixel hosts when pixels enabled`), **every user string HTML-escaped**, URLs validated to http(s)/mailto/tel.
   Footer: "Made with QRForge" (unless `removeBranding`) + "Report this page" link → `APP_URL/help/contact?topic=abuse&code=<shortUrl>`.
   Theme color per code: `content.theme` optional hex, default `#1F6F50`.
   Mockups: `docs/design/ScanMenu.dc.html` (menu), `docs/design/Paused.dc.html` (paused/expired).
5. Pixels (utmPixels): when `pixels.metaPixelId`/`pixels.googleTagId` present, hosted pages include the snippets (nonce'd).
   For plain redirects with pixels, serve a tiny interstitial page that fires pixels then `location.replace()` after ≤ 300 ms.

---------------------------------------------------------------------------------------------------------------------
## 9. Integrations

**Polar** (`lib/polar.ts`): base `https://api.polar.sh` (prod) or `https://sandbox-api.polar.sh` (`POLAR_SERVER=sandbox`),
`Authorization: Bearer POLAR_ACCESS_TOKEN`.
- Checkout: `POST /v1/checkouts/` `{ products:[productId], external_customer_id, customer_email, success_url, metadata:{org_id} }` → `.url`.
- Portal: `POST /v1/customer-sessions/` `{ external_customer_id }` → `.customer_portal_url`.
- Subscriptions: `GET /v1/subscriptions/{id}` (current status; the wipe re-reads renewing ones before revoking),
  `DELETE /v1/subscriptions/{id}` (revoke: account deletion, retention wipe, orphan webhooks).
- Webhook signature (Standard Webhooks, as done by Polar's SDK): headers `webhook-id`, `webhook-timestamp`, `webhook-signature`
  (space-separated `v1,<base64sig>` entries). Key bytes = UTF-8 bytes of `POLAR_WEBHOOK_SECRET` (Polar's SDK base64-encodes the
  secret before handing it to the standard-webhooks lib, which base64-decodes it — net effect: raw UTF-8 bytes). Signed content =
  `${id}.${timestamp}.${rawBody}`, HMAC-SHA256, base64. Constant-time compare. Reject if |now − timestamp| > 5 min.
- Product env vars: `POLAR_PRODUCT_STARTER_MONTH`, `…_STARTER_YEAR`, `…_ADVANCED_MONTH`, `…_ADVANCED_YEAR`, `…_PROFESSIONAL_MONTH`, `…_PROFESSIONAL_YEAR`.
- `apps/worker/scripts/polar-setup.mjs`: node script that creates the 6 recurring products (USD, prices from §3, no trial) via
  `POST /v1/products/` and prints the env lines. Reads `POLAR_ACCESS_TOKEN`, `POLAR_SERVER` from env/`.dev.vars`.
**Resend** (`lib/email.ts`): `POST https://api.resend.com/emails` `{from: EMAIL_FROM, to, subject, html, text, reply_to?}`.
If `RESEND_API_KEY` missing → log the email to console (dev). Templates in `apps/worker/src/emails/*.ts` return `{subject, html, text}`
with a shared simple branded layout (tokens below). Emails: magic link, invite, welcome (after first login), trial 2-days-left,
plan ended / data deleted in 30 days / in 7 days (`emails/expiry.ts`, owners + admins; UTC dates with "(UTC)"; links carry
`?org=<orgId>`), ticket received (auto-reply), ticket to support, staff reply. Links about one workspace use
`workspaceAppUrl(APP_URL, path, orgId, params)` → `APP_URL/app<path>?<params>&org=<orgId>` (`ORG_QUERY_PARAM`); the app
switches to that workspace when the user is a member.
**Google OAuth**: `https://accounts.google.com/o/oauth2/v2/auth` (scope `openid email profile`, PKCE S256), token
`https://oauth2.googleapis.com/token`, user info from the id_token payload (verify `aud`, `iss`, `exp`, `email_verified`) or
`https://openidconnect.googleapis.com/v1/userinfo`. Disabled (button hidden via `GET /api/auth/providers` → `{google:boolean}`) if not configured.
**Cloudflare for SaaS** (`lib/cloudflare.ts`): `POST https://api.cloudflare.com/client/v4/zones/${CF_ZONE_ID}/custom_hostnames`
`{hostname, ssl:{method:'http', type:'dv'}}`, `GET …/custom_hostnames/:id`, `DELETE …`. Customer instruction: CNAME `hostname → CUSTOM_DOMAIN_TARGET` (env, e.g. `domains.qrforge.example`).
**Google Safe Browsing** v4 (`lib/safety.ts`) optional via `SAFE_BROWSING_API_KEY`.

---------------------------------------------------------------------------------------------------------------------
## 10. Worker environment (`apps/worker/src/env.ts`, `wrangler.jsonc`, `.dev.vars.example`)

Bindings: `DB` (D1 `qrforge`), `FILES` (R2 `qrforge-files`), `RL_AUTH` (ratelimit 5/60s), `RL_PUBLIC` (ratelimit 30/60s).
Vars: `ENVIRONMENT` (development|production), `APP_URL`, `API_URL`, `SHORT_URL`, `COOKIE_DOMAIN` (empty in dev), `EMAIL_FROM`,
`SUPPORT_EMAIL`, `CUSTOM_DOMAIN_TARGET`, `POLAR_SERVER`; optional `EMAIL_DAILY_LIMIT`, `FILES_PUBLIC_URL`,
`EXPORT_ROWS_PER_REQUEST`, `CRON_EXPIRY_EMAILS_PER_RUN` (15), `CRON_TRIAL_EMAILS_PER_RUN` (10), `WIPE_ROW_WRITES_PER_RUN`
(20000).
Secrets: `SESSION_SECRET`, `RESEND_API_KEY?`, `GOOGLE_CLIENT_ID?`, `GOOGLE_CLIENT_SECRET?`, `POLAR_ACCESS_TOKEN?`,
`POLAR_WEBHOOK_SECRET?`, `POLAR_PRODUCT_*?`, `SAFE_BROWSING_API_KEY?`, `CF_API_TOKEN?`, `CF_ZONE_ID?`, `ADMIN_EMAILS?`, `SENTRY_DSN?`.
Cron trigger `0 9 * * *`. `compatibility_date` recent, `compatibility_flags: ["nodejs_compat"]`.
Hono app type: `Hono<{ Bindings: Env; Variables: { user?: UserRow; org?: OrgRow; role?: Role; plan?: PlanInfo } }>`.
Middlewares (in `lib/http.ts` and `lib/context.ts`): `cors`, `errorHandler` (maps `HttpError` + ZodError → error format),
`requireAuth`, `requireOrg(minRole)`, `validate(schema)` helper, `json(c, data, status?)`. `lib/db.ts`: tiny typed helpers
(`first`, `all`, `run`, `batch`) over D1 prepared statements + row↔model mappers. `lib/ids.ts`: `newId()` (21-char nanoid),
`newSlug(len=7)` base62, `randomToken()` (32 bytes base64url). `lib/crypto.ts`: `sha256Hex`, `hmacHex`, `timingSafeEqual`,
`pbkdf2Hash/Verify`. `lib/time.ts`: `now()`, `DAY`, `monthKey()`.
Local dev: `wrangler dev` (local D1/R2 via Miniflare), `npm run db:migrate:local` = `wrangler d1 migrations apply qrforge --local`.
Tests: vitest (node env) using **Miniflare** to get a real local D1 + R2: `test/helpers.ts` creates a Miniflare instance,
applies `migrations/*.sql`, builds an `env` object and exposes `call(method, path, {body, cookie, orgId})` against
`app.fetch(req, env, ctx)`; also `loginAs(email)` helper that inserts user/org/session directly and returns the cookie.

---------------------------------------------------------------------------------------------------------------------
## 11. Dependencies

- root dev: `typescript`, `vitest`, `concurrently`, `prettier`
- `packages/shared`: `zod@^4`
- `packages/qr`: `qrcode-generator`; dev: `@resvg/resvg-js`, `jsqr`, `pngjs`
- `apps/worker`: `hono`, `@qrforge/shared`, `@qrforge/qr`; dev: `wrangler`, `miniflare`, `@cloudflare/workers-types`, `@sentry/cloudflare` (optional runtime dep)
- `apps/web`: `astro`, `@astrojs/react`, `@astrojs/sitemap`, `react`, `react-dom`, `react-router`, `@tanstack/react-query`,
  `tailwindcss`, `@tailwindcss/vite`, `@tailwindcss/typography`, `jspdf`, `svg2pdf.js`, `jszip`, `papaparse`, `jsqr`,
  `@qrforge/shared`, `@qrforge/qr`, `posthog-js`; dev: `@types/react`, `@types/react-dom`, `@types/papaparse`, `pagefind`, `@astrojs/check`

---------------------------------------------------------------------------------------------------------------------
## 12. Web (apps/web)

Design tokens (Tailwind v4 `@theme` in `src/styles/global.css`, also exported as TS in `packages/shared/src/tokens.ts` for emails & landing pages):
`--color-paper:#F5F3EC` (page ground) · `--color-paper-2:#FAF9F5` · `--color-surface:#FFFFFF` · `--color-ink:#17171B` ·
`--color-ink-2:#2E2E33` · `--color-body:#45443F` · `--color-muted:#5B5A57` · `--color-line:#E2DED3` · `--color-line-2:#C9C4B6` ·
`--color-sand:#E9E6DC` · `--color-accent:#1F6F50` (green, white text OK) · `--color-accent-ink:#154D38` · `--color-accent-soft:#E3F0E9` ·
`--color-amber:#F2B544` (ink text only) · `--color-warn-soft:#FBEBC8` · `--color-warn-ink:#6B4A07` · `--color-danger:#B42318` · `--color-danger-soft:#FDECEA`.
Fonts (Google Fonts): **Bricolage Grotesque** 500/700 (display), **IBM Plex Sans** 400/500/600 (body), **IBM Plex Mono** 500 (data/labels).
Radii 10–20 px, 1 px `line` borders, no gradients/emoji; stroke SVG icons (inline, 1.8–2.2 px). Focus rings visible
(`outline: 2px solid var(--color-accent); outline-offset: 2px`). Min touch target 44 px. WCAG AA contrast.

Site pages (WEB-SITE): `/` home, `/pricing`, `/features` (optional), `/qr-types` (optional), `/legal/privacy`, `/legal/terms`,
`/legal/dpa`, `/legal/acceptable-use`, `/help` (topics + search + popular), `/help/[topic]`, `/help/[topic]/[slug]`, `/help/contact`
(form posts to `/api/support/tickets`, prefill `?topic=&code=`), `/404`. SEO: title/description/OG per page, sitemap, robots.txt.
`public/.htaccess` for Hostinger: HTTPS redirect, `/app/*` → `/app/index.html` fallback (unless file exists), long cache for
`/_astro/*`, gzip/brotli via mod_deflate, security headers. Help content collection `help` (glob loader over
`src/content/help/**/*.md`) with frontmatter `{title, description, topic, order, popular?:boolean, updated: date, plans?: string[]}`.
Topics (slug → name): `getting-started` Getting started · `designing` Designing codes · `dynamic` Dynamic codes · `landing-pages`
Landing pages · `analytics` Scan analytics · `printing` Printing & downloads · `billing` Billing & plans · `account` Team & account.
Pagefind: `npm run build` = `astro build && pagefind --site dist --glob "help/**/*.html"`; search UI on /help uses the Pagefind UI
JS/CSS (`/pagefind/pagefind-ui.js`) styled with tokens. Article "Was this helpful?" posts to `/api/support/votes`.
`PUBLIC_API_URL` env (default `http://localhost:8787`) used by site + app.

App (WEB-APP-*): routes under `/app`: `login`, `invite`, `` (codes list = dashboard with onboarding checklist, stats tiles,
folders, search, filters, bulk select actions, trash view), `codes/new` (wizard: 1 Type → 2 Content → 3 Design → 4 Download),
`codes/:id` (detail: preview, short link copy, quick stats, edit tabs Content / Design / Rules / Tracking(UTM+pixels) / Feedback),
`analytics` (org-wide + per-code filter), `bulk`, `team`, `domains`, `billing`, `settings` (profile, workspace name, brand kit,
templates, data export, delete account), `support` (my tickets + link to help), `admin/*` (only for admins).
App shell per mockup `docs/design/Dashboard.dc.html` (dark left nav, trial/plan card at bottom). Upgrade prompts: any 402
`plan_limit` opens an upgrade dialog linking to `/app/billing`. Trial countdown banner when ≤ 3 days left; expired banner
when plan `none`. API client: `src/app/api/client.ts` = typed `api.get/post/patch/del` with `credentials:'include'`,
`X-Org-Id` from localStorage, throws `ApiError {status, code, message, limit}`; query hooks per area live with pages.
Designer (WEB-APP-1) per mockup `docs/design/Designer.dc.html`: live SVG preview via `@qrforge/qr` `renderSvg`, controls for all
Design fields, logo upload (`/api/uploads`, purpose logo), brand-kit & template apply/save, scannability panel (contrast +
decode test with `jsqr` on a rasterized canvas), frame presets. Download dialog: PNG (512/1024/2048/4096 px via canvas),
SVG, PDF (jsPDF + svg2pdf, A4/Letter/custom mm with print-size guidance: min size ≈ scan distance ÷ 10), EPS (renderEps).
Mark onboarding flags (`PATCH /org {onboarding}`) on first download etc.
Bulk (WEB-APP-2): CSV template download, papaparse upload, column mapping (name,type,url/content fields,folder,tags), preview
table with per-row validation using shared zod schemas, submit to `/codes/bulk` in chunks ≤ plan limit, then ZIP of PNG/SVG via jszip.
Charts: lightweight hand-built SVG components (bar/area series, horizontal bars, 24h/weekday heat strip) using tokens; no chart lib.

---------------------------------------------------------------------------------------------------------------------
## 13. Deployment (full guide: docs/SELF_HOSTING.md)

1. Domain stays at Hostinger; switch nameservers to Cloudflare (free). Records: `@`/`www` A → Hostinger IP (proxied), MX → Hostinger mail,
   Resend DKIM/SPF, `api` + `q` → Worker custom domains.
2. `wrangler d1 create qrforge`, `wrangler r2 bucket create qrforge-files`, put ids into `wrangler.jsonc`, `wrangler d1 migrations apply qrforge --remote`,
   `wrangler secret put …`, `wrangler deploy`.
3. Polar: create org → access token → `node apps/worker/scripts/polar-setup.mjs` → set product env vars → webhook endpoint
   `https://api.<domain>/api/webhooks/polar` with events `subscription.*`.
4. Web: `PUBLIC_API_URL=https://api.<domain> npm run build -w @qrforge/web` → upload `apps/web/dist/` to Hostinger `public_html/`
   (GitHub Action `.github/workflows/deploy.yml` with FTP secrets `FTP_SERVER`, `FTP_USERNAME`, `FTP_PASSWORD`; worker deploy with `CLOUDFLARE_API_TOKEN`).

Monthly cost at launch: $0 beyond the existing Hostinger plan + domain. First paid step: Workers Paid $5/mo (10M requests, 30 s CPU,
50M D1 writes/month). On Workers Free the binding limit is D1 writes, not requests: a recorded scan costs 6 row writes, so
the whole platform manages about 15k recorded scans/day (a D1 daily limit fails every query until 00:00 UTC; redirects then
run from the 24 h stale copy of each code). Move to Workers Paid before ~10k scans/day. Analytics read daily rollups
(`scan_daily`, filled by the cron) for past days. Emails: Resend free is 100/day; the worker's `EMAIL_DAILY_LIMIT` budget
(default 90) keeps sign-in links working. Customer custom domains need the `*/*` route plus "Worker: None" routes for the apex
and www (docs/SELF_HOSTING.md), and an ownership TXT record per claim.
