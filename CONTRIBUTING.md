# Contributing to QRForge

Thanks for helping. Bug reports, fixes, docs, translations of help articles and new ideas are all welcome.

## Before you start

- **Bugs:** search the [existing issues](https://github.com/nishankk18/qrforge/issues) first, then open a
  [bug report](https://github.com/nishankk18/qrforge/issues/new?template=bug_report.yml) with steps to reproduce.
- **Bigger changes:** open a [feature request](https://github.com/nishankk18/qrforge/issues/new?template=feature_request.yml)
  before writing a lot of code, so we can agree on the approach.
- **Security issues:** don't open a public issue. Follow [SECURITY.md](SECURITY.md).

## Development setup

You need Node.js 22.12 or newer and npm. No Cloudflare account is needed for local work: Wrangler emulates D1 and R2.

```bash
git clone https://github.com/nishankk18/qrforge.git
cd qrforge
npm ci
npm run db:migrate:local
npm run dev                  # worker on :8787, site + dashboard on :4321
node scripts/seed-demo.mjs   # demo data; then sign in as admin@example.com
```

[docs/SELF_HOSTING.md](docs/SELF_HOSTING.md) covers the dev sign-in flow, every environment variable and deployment.
[docs/SPEC.md](docs/SPEC.md) describes the architecture and the API contract.

On Windows, keep the clone in a short path (for example `C:\dev\qrforge`). The dev scripts include a helper for long
paths, but short paths avoid trouble with native tools.

## Where things live

| You want to change… | Look in |
|---|---|
| Plans, limits, QR types, content schemas, API request/response shapes | `packages/shared/src` (shared by the worker and the dashboard) |
| How QR codes are drawn (SVG, EPS) | `packages/qr/src` |
| API routes, scan redirects, landing pages, emails, cron | `apps/worker/src` |
| Database schema | a **new** file in `apps/worker/migrations/` (never edit an applied migration) |
| Dashboard (React) | `apps/web/src/app` |
| Public site, help articles, legal pages | `apps/web/src/pages`, `apps/web/src/content/help` |

## Making a change

1. Create a branch from `main`.
2. Keep the change focused. One pull request per fix or feature is easiest to review.
3. Add or update tests. The worker tests run against a real local D1 and R2 through Miniflare, so you can test routes
   end to end (see `apps/worker/test/helpers.ts`). Don't weaken or skip existing tests to make a change pass.
4. If you change behaviour that users see, update the matching help article in `apps/web/src/content/help`. Some tests
   check that the help center describes the app correctly.
5. Run the full check suite before you push:

   ```bash
   npm run typecheck
   npm run lint
   npm test
   npm run build
   ```

6. Open a pull request and fill in the template. For UI changes, add a screenshot.

## Conventions

- TypeScript in strict mode everywhere. Validate every input with the zod schemas from `packages/shared`.
- Every database query that touches workspace data must be scoped to the active workspace (`org_id`).
- Escape all user text in HTML output. Landing pages and emails are plain template strings, so this matters.
- Keep the scan path cheap: it has to fit the Workers Free plan's 10 ms of CPU per request.
- UI text is plain and friendly: short sentences, no jargon, no exclamation marks.
- Match the style of the code around your change. Prettier settings are in `.prettierrc`.

## License

QRForge is licensed under [AGPL-3.0](LICENSE). By contributing, you agree that your contribution is licensed under
the same license. There is no separate contributor agreement to sign.
