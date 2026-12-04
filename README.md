<div align="center">

<img src="docs/images/logo.svg" alt="QRForge logo" width="96" height="96">

# QRForge

**Dynamic QR codes you can change after printing.**

The open-source, self-hosted alternative to paid QR code platforms: styled designer, scan analytics,<br>
hosted landing pages, bulk creation and teams, running on Cloudflare's free tier.

<p>
  <a href="https://github.com/nishankk18/qrforge/stargazers"><img src="https://img.shields.io/github/stars/nishankk18/qrforge?style=flat-square&logo=github&color=F2B544&labelColor=17171B" alt="GitHub stars"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-1F6F50?style=flat-square&labelColor=17171B" alt="License: AGPL-3.0"></a>
  <a href="https://github.com/nishankk18/qrforge/commits/main"><img src="https://img.shields.io/github/last-commit/nishankk18/qrforge?style=flat-square&labelColor=17171B" alt="Last commit"></a>
  <a href="https://github.com/nishankk18/qrforge/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/nishankk18/qrforge/ci.yml?branch=main&style=flat-square&label=CI&labelColor=17171B" alt="CI status"></a>
  <img src="https://img.shields.io/badge/TypeScript-strict-3178C6?style=flat-square&logo=typescript&logoColor=white&labelColor=17171B" alt="TypeScript strict">
  <img src="https://img.shields.io/badge/Cloudflare-Workers%20%2B%20D1-F38020?style=flat-square&logo=cloudflare&logoColor=white&labelColor=17171B" alt="Cloudflare Workers + D1">
  <a href="CONTRIBUTING.md"><img src="https://img.shields.io/badge/PRs-welcome-1F6F50?style=flat-square&labelColor=17171B" alt="PRs welcome"></a>
</p>

<p>
  <a href="#-quick-start"><b>Quick start</b></a> ·
  <a href="#-features"><b>Features</b></a> ·
  <a href="#-screenshots"><b>Screenshots</b></a> ·
  <a href="#-how-it-compares"><b>Compare</b></a> ·
  <a href="#-roadmap"><b>Roadmap</b></a> ·
  <a href="https://github.com/nishankk18/qrforge/issues/new?template=bug_report.yml"><b>Report a bug</b></a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/banner-dark.png">
  <img src="docs/images/banner-light.png" alt="QRForge: dynamic QR codes you can change after printing. The dashboard next to a phone showing a hosted menu page." width="100%">
</picture>

<br><br>

<img src="docs/images/demo.gif" alt="Demo: creating a dynamic QR code in QRForge" width="100%">

<sub><i>New QR code → pick a type → add the link → style it with a live scannability check → save and download → see the scans in Analytics.</i></sub>

</div>

---

## 🤔 Why QRForge

Paid QR platforms are convenient until you stop paying. These complaints come up again and again in public reviews
(Trustpilot, read 3 December 2026), and they shaped how QRForge works:

| What people run into | How QRForge handles it |
|---|---|
| Flyers and table cards printed during a free trial [stop working](https://www.trustpilot.com/reviews/6affeeee4f4ebe8f67cf558d) when the trial ends, and the codes [stay broken](https://www.trustpilot.com/reviews/6966505f7d810abde6bb82a5) on paper | Self-hosted, the short links run on **your own Cloudflare account**. Nothing expires unless you configure plans. Static WiFi, vCard, event and text codes never touch a server at all. |
| Surprise renewals and [refunds refused](https://www.trustpilot.com/reviews/6afdfa2c78ad97ab15c2a89b) after a code is no longer needed | No subscription to run it yourself. The [stack fits the free tiers](docs/SELF_HOSTING.md#monthly-cost) of Cloudflare and Resend. |
| Plan benefits [cut after an acquisition](https://www.trustpilot.com/reviews/68af1e684822f58e91354923) and prices that keep rising | AGPL-3.0 source you can read, fork and keep. Your data lives in your own database, and owners can export it as JSON at any time. |
| Few dynamic codes on the cheapest plans, and analytics history that disappears after 30–60 days | Limits are a config file you control ([`plans.ts`](packages/shared/src/plans.ts)). Raw scans are kept for 13 months, and daily rollups keep longer-range charts cheap. |
| Codes that go dark when a monthly scan cap is reached | A scan limit only stops *recording* details. **Printed codes keep redirecting**, even when the database's daily quota runs out. |

## ✨ Features

<table>
<tr>
<td width="50%" valign="top">

### 🔁 Dynamic codes
- Change where a printed code points, any time
- 20 types: website, vCard, menu, PDF, link list, social, app stores, images, video, MP3, coupon, event, feedback, WiFi, email, SMS, phone, text, location, WhatsApp
- Pause, expiry date, scan limit and password protection
- Smart redirects by country, device, language, schedule (with time zone) or weighted A/B split
- UTM builder plus Meta Pixel and Google tag on landing pages

</td>
<td width="50%" valign="top">

### 🎨 Designer
- Colours, linear or radial gradients, transparent backgrounds
- 5 dot styles and 3 eye frame and eye dot styles
- Logo upload with module clearing, and "scan me" frames (caption, card, badge)
- Error correction and quiet zone controls
- **Live scannability check**: contrast warnings plus a real decode of the rendered code in your browser
- Download PNG (512–4096 px), SVG, PDF (A4, Letter or custom size, with print-size guidance) and EPS

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 📊 Scan analytics
- Scans and unique scanners per day, countries, cities, devices, operating systems, browsers and languages
- Busiest hours and weekdays, top codes, per-code drill-down
- CSV export of raw scans
- **No IP addresses stored**: unique visitors are counted with a hash that rotates daily

</td>
<td width="50%" valign="top">

### 📱 Hosted landing pages
- Server-rendered, mobile-first pages for menus, vCards (with "Save contact"), link lists, social profiles, PDFs, galleries, video, audio, coupons, events (with "Add to calendar") and feedback forms
- Tiny and fast: the demo menu page is about 6.5 KB of HTML
- Strict content security policy, with all user text escaped
- A "Report this page" link on every hosted page

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 👥 Workspaces and teams
- Invite teammates as owner, admin, editor or viewer
- Folders, tags, saved design templates and a workspace brand kit
- Custom short domains through Cloudflare for SaaS, with verification
- Trash with 30-day restore, onboarding checklist, multi-workspace switching

</td>
<td width="50%" valign="top">

### 📦 Bulk and data
- Bulk create from CSV: column mapping, row-by-row validation, then a ZIP of PNG or SVG files plus a CSV of short links
- Batch pause, move, trash and restore
- Account export and deletion (GDPR)
- Short links of deleted codes are retired forever, so nobody can take over a printed code

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 💳 Run it as a paid service (optional)
- Three ready-made plans with limits and feature gates, plus a no-card 7-day trial
- [Polar.sh](https://polar.sh) checkout, customer portal and signed webhooks
- Expiry handling: dynamic codes pause, the dashboard locks, reminder emails go out, and data is deleted after a year
- Admin panel: stats, workspaces, plan overrides, code blocking, support tickets

</td>
<td width="50%" valign="top">

### 🛡️ Safety and operations
- Passwordless sign-in: magic links with a confirm page so email scanners can't use them up, plus optional Google sign-in
- Rate limits, an optional Cloudflare Turnstile check and a daily email budget
- Phishing protection: an admin blocklist (applied retroactively) and optional Google Safe Browsing lookups
- A help center with 41 articles and search (Pagefind), plus a support inbox with ticket threads

</td>
</tr>
</table>

## 📸 Screenshots

<img src="docs/images/screenshots/app-codes.png" alt="QR codes dashboard with usage tiles, folders and the codes list" width="100%">

<table>
<tr>
<td width="50%"><img src="docs/images/screenshots/wizard-3-design.png" alt="Designer with live preview and frame options"><br><sub><b>Designer</b>: frames, shapes and a live scannability check</sub></td>
<td width="50%"><img src="docs/images/screenshots/app-analytics.png" alt="Analytics with scans per day"><br><sub><b>Analytics</b>: scans per day, unique scanners, top country</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/images/screenshots/app-code-detail.png" alt="Code detail with editable content and a phone preview"><br><sub><b>Code detail</b>: edit content, design, rules and tracking</sub></td>
<td width="50%"><img src="docs/images/screenshots/site-home.png" alt="Public home page"><br><sub><b>Public site</b>: home, pricing, help center and legal pages</sub></td>
</tr>
</table>

<table>
<tr>
<td width="25%"><img src="docs/images/screenshots/phone-scan-menu.png" alt="Hosted menu page on a phone"><br><sub>Menu page</sub></td>
<td width="25%"><img src="docs/images/screenshots/phone-scan-vcard.png" alt="Hosted vCard page on a phone"><br><sub>vCard page</sub></td>
<td width="25%"><img src="docs/images/screenshots/phone-scan-links.png" alt="Hosted link list on a phone"><br><sub>Link list</sub></td>
<td width="25%"><img src="docs/images/screenshots/phone-app-codes.png" alt="Dashboard at phone width"><br><sub>Dashboard on a phone</sub></td>
</tr>
</table>

<details>
<summary><b>More screenshots (14)</b></summary>

<br>

| | |
|---|---|
| ![Pick a type](docs/images/screenshots/wizard-1-type.png) | ![Content step](docs/images/screenshots/wizard-2-content.png) |
| *New code, step 1: 20 types* | *Step 2: content, with a phone preview* |
| ![Bulk create](docs/images/screenshots/app-bulk.png) | ![Team](docs/images/screenshots/app-team.png) |
| *Bulk create from CSV* | *Team members and roles* |
| ![Billing](docs/images/screenshots/app-billing.png) | ![Settings](docs/images/screenshots/app-settings.png) |
| *Billing (Polar.sh)* | *Settings: profile, brand kit, privacy and data* |
| ![Admin](docs/images/screenshots/app-admin.png) | ![Plan ended](docs/images/screenshots/app-plan-ended.png) |
| *Admin overview* | *Lock screen after a plan ends (paid-service mode)* |
| ![Pricing](docs/images/screenshots/site-pricing.png) | ![Help center](docs/images/screenshots/site-help.png) |
| *Pricing page* | *Help center with search* |

| | | | |
|---|---|---|---|
| ![Coupon](docs/images/screenshots/phone-scan-coupon.png) | ![Event](docs/images/screenshots/phone-scan-event.png) | ![Feedback](docs/images/screenshots/phone-scan-feedback.png) | ![Analytics on a phone](docs/images/screenshots/phone-app-analytics.png) |
| *Coupon* | *Event* | *Feedback* | *Analytics on a phone* |

All screenshots use demo data from `scripts/seed-demo.mjs`.

</details>

## ⚖️ How it compares

| | **QRForge** (self-hosted) | QR Code Generator PRO | Uniqode | QR TIGER | Bitly | QR Code Monkey |
|---|---|---|---|---|---|---|
| Open source | ✅ AGPL-3.0 | ❌ | ❌ | ❌ | ❌ | ❌ |
| Free option | Free software; you pay only your hosting (fits free tiers) | 14-day trial | 14-day trial | ✅ 3 dynamic codes, 500 scans each | ✅ with ads, 2 QR codes/month | ✅ static codes only |
| Cheapest paid plan | — | Not shown as text on the pricing page | $9/mo, billed yearly | $7/mo | $10/mo, annual only | — |
| Dynamic codes on the cheapest plan | You set the limit | 2 | 15 | 12 | 5 per month | ❌ none |
| Scan analytics | ✅ 13 months of raw scans | ✅ (Starter: 10,000 scans) | ✅ 60 days on Essential | ✅ | ✅ 30 days on Core | ❌ |
| Custom short domain | ✅ | Not listed | Plus plan or add-on (the page lists both) | ✅ Regular plan | ✅ Core plan (with conditions) | ❌ |
| Bulk creation | ✅ CSV → ZIP | 100 per CSV (Advanced) | 15 per batch (Essential) | ✅ | From Growth | ❌ |
| When the subscription ends | Nothing to end: it runs on your account | Reviewers report printed codes stop working | Its FAQ says dynamic codes stop working | Not checked | Not checked | Static codes keep working |

<sub>Competitor details are from each vendor's public pricing page or FAQ, read on 3 December 2026. Plans and prices change often, so check before you rely on them. Corrections are welcome as a pull request.</sub>

## 🚀 Quick start

You need **Node.js 22.12 or newer** and npm. Everything runs locally, including the Cloudflare parts: D1 and R2 are emulated by Wrangler, and no accounts are needed.

```bash
git clone https://github.com/nishankk18/qrforge.git
cd qrforge
npm ci
npm run db:migrate:local
npm run dev            # API + short links on :8787, site + dashboard on :4321
```

In a second terminal, add demo data (folders, 10 sample codes and 30 days of scans):

```bash
node scripts/seed-demo.mjs
```

Then open **http://localhost:4321/app/login**, enter `admin@example.com` and press **Open sign-in link**. In development the sign-in link is shown on screen instead of being emailed. This demo account is an admin on the Professional plan. To see what an expired workspace looks like, run `node scripts/seed-demo.mjs --email expired-demo@example.com --expired` and sign in with that address.

> **Using it for yourself?** New workspaces start with a 7-day trial, because QRForge can also run as a paid service. Add your email to `ADMIN_EMAILS`, then give your workspace a permanent plan under **Admin → Workspaces → Plan override**, or edit the limits in [`packages/shared/src/plans.ts`](packages/shared/src/plans.ts).

<details>
<summary><b>Optional extras</b>: email, Google sign-in, billing, custom domains, scheduled jobs</summary>

<br>

All of these are switched off until you set the matching variables in `apps/worker/.dev.vars`. Copy [`.dev.vars.example`](apps/worker/.dev.vars.example) to start.

| Extra | Set | Notes |
|---|---|---|
| Real emails | `RESEND_API_KEY`, `EMAIL_FROM` | Without a key, emails are printed in the worker console |
| Google sign-in | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | The button appears once both are set |
| Billing | `POLAR_ACCESS_TOKEN`, `POLAR_WEBHOOK_SECRET`, `POLAR_SERVER=sandbox` | `node apps/worker/scripts/polar-setup.mjs` creates the 6 products and prints their ids |
| Custom domains | `CF_API_TOKEN`, `CF_ZONE_ID`, `CUSTOM_DOMAIN_TARGET` | Cloudflare for SaaS custom hostnames |
| Bot check | `TURNSTILE_SECRET_KEY` (worker) + `PUBLIC_TURNSTILE_SITE_KEY` (web) | Set both, or neither |
| Daily jobs | `npm run dev -w @qrforge/worker -- --test-scheduled`, then open `/__scheduled` | Runs reminders, rollups and clean-up once |

</details>

Deploying your own instance (Cloudflare Workers, D1 and R2 for the API, and any static host for the site) is covered step by step in **[docs/SELF_HOSTING.md](docs/SELF_HOSTING.md)**.

## 🏗️ Architecture

```mermaid
flowchart LR
  phone(["📱 Phone camera"]) -->|"scan q.example.com/abc"| worker
  browser(["💻 Browser"]) -->|"static files"| site["Static host<br/>Astro site + React dashboard"]
  browser -->|"/api · session cookie"| worker
  subgraph cf["Cloudflare (free tier)"]
    worker["Worker (Hono)<br/>API · redirects · landing pages"]
    cache[("Edge cache<br/>60 s")]
    d1[("D1<br/>SQLite")]
    r2[("R2<br/>uploads")]
    cron["Daily cron<br/>09:00 UTC"]
    worker <--> cache
    worker <--> d1
    worker <--> r2
    cron --> worker
  end
  worker -->|"email"| resend["Resend"]
  worker <-->|"checkout · webhooks"| polar["Polar.sh<br/>(optional)"]
```

- **Free tier first.** The Workers Free plan allows 10 ms of CPU per request. Sign-in is passwordless, so there's no password hashing. Landing pages are plain template strings. The redirect cache uses the Cache API rather than KV, whose free tier allows only 1,000 writes a day. Analytics read daily rollups instead of scanning raw rows.
- **Printed codes come first.** Redirects never depend on scan limits. If D1 fails, for example because the daily quota is used up, scans are served from the last known copy. Short links of deleted codes are retired instead of reused.
- **One contract, one renderer.** The API and the dashboard share zod schemas from `packages/shared`. QR codes come from our own renderer (`packages/qr`), which the test suite checks by decoding what it draws.

| Layer | Tech |
|---|---|
| API, redirects, landing pages | [Hono](https://hono.dev) on Cloudflare Workers, with D1, R2, the Cache API and Rate Limiting bindings |
| Site and dashboard | [Astro](https://astro.build) 7 (static) with a React 19 single-page app, react-router 7, TanStack Query 5, Tailwind CSS 4 |
| Shared contracts | TypeScript (strict) and [zod](https://zod.dev) 4 |
| QR rendering | Our own SVG/EPS renderer on top of `qrcode-generator`; PDF via jsPDF + svg2pdf.js; ZIP via JSZip |
| Search, email, billing | Pagefind, Resend, Polar.sh |
| Tests and tooling | Vitest with Miniflare (a real local D1 and R2), ESLint, GitHub Actions, CodeQL |

## 🗂️ Project layout

```text
apps/
  web/        Astro site (home, pricing, help center, legal) + React dashboard under /app
  worker/     Hono worker: API, scans, landing pages, emails, cron, webhooks, D1 migrations
packages/
  shared/     plans, QR types and content schemas, design and rules, API contracts (zod)
  qr/         QR matrix + SVG/EPS renderer, tested by decoding the output
scripts/      seed-demo.mjs (demo data), long-paths.mjs (Windows long-path helper)
docs/         SELF_HOSTING.md (setup + deployment), SPEC.md (architecture spec), images/, design/
```

## 🧪 Testing

```bash
npm run typecheck   # tsc everywhere + astro check
npm run lint        # ESLint
npm test            # Vitest in every workspace
npm run build       # static site + search index + worker dry-run bundle
```

There are about 1,700 tests in 82 files. The worker tests run against a real local D1 database and R2 bucket through Miniflare. The QR renderer is tested by rendering codes, rasterising them with resvg and decoding them with jsQR. CI runs all of the above plus `npm audit` on shipped dependencies and CodeQL.

## 🧭 Roadmap

- [x] Dynamic codes, 20 types, smart redirects, password, expiry and scan limits
- [x] Styled designer with a live scannability check; PNG, SVG, PDF and EPS export
- [x] Scan analytics with daily rollups and CSV export
- [x] Hosted landing pages, bulk CSV, teams, folders, templates, custom domains
- [x] Optional paid-service mode: plans, trial, Polar billing, expiry handling, admin panel
- [x] Help center, support tickets, data export and account deletion
- [ ] Dark mode
- [ ] Import codes from other platforms (QR images and CSV exports)
- [ ] Translations
- [ ] Browser end-to-end tests in CI
- [ ] Verified runs against live Polar, Resend, Google and Cloudflare for SaaS accounts. So far these integrations are only tested against faked responses.

## 🤝 Contributing

Contributions are welcome. Read **[CONTRIBUTING.md](CONTRIBUTING.md)** for the dev setup and conventions.

| 🐛 Found a bug? | 💡 Have an idea? | 🔒 Security issue? | 📖 Docs |
|---|---|---|---|
| [Open a bug report](https://github.com/nishankk18/qrforge/issues/new?template=bug_report.yml) | [Request a feature](https://github.com/nishankk18/qrforge/issues/new?template=feature_request.yml) | [Report it privately](https://github.com/nishankk18/qrforge/security/advisories/new) (see [SECURITY.md](SECURITY.md)) | [Self-hosting guide](docs/SELF_HOSTING.md) · [Spec](docs/SPEC.md) |

## ⭐ Star history

<a href="https://star-history.com/#nishankk18/qrforge&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=nishankk18/qrforge&type=Date&theme=dark">
    <img src="https://api.star-history.com/svg?repos=nishankk18/qrforge&type=Date" alt="Star history chart" width="100%">
  </picture>
</a>

## 📄 License

QRForge is licensed under the **[GNU Affero General Public License v3.0](LICENSE)**. You can use, self-host, modify and share it freely. If you run a modified version as a network service, you must publish your changes under the same license.

<div align="center"><sub><a href="#qrforge">Back to top ↑</a></sub></div>
