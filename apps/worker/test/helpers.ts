/// <reference types="vite/client" />
/**
 * Test harness: a real local D1 + R2 via Miniflare, migrations applied, and helpers to call the Hono app.
 *
 *   let env: TestEnv;
 *   beforeAll(async () => { env = await createTestEnv(); });
 *   afterAll(() => env.dispose());
 *   beforeEach(() => resetDb(env));
 *
 *   const { cookie, orgId } = await loginAs(env, 'ann@example.com', { plan: 'professional' });
 *   const res = await call(env, 'POST', '/api/codes', { cookie, orgId, json: { … } });
 *   expect(res.status).toBe(200);
 *   await res.flush(); // wait for ctx.waitUntil work (e.g. scan recording)
 */
import type { PlanId } from '@qrforge/shared';
import type { Role } from '@qrforge/shared/api';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import type { Env } from '../src/env';
import { app } from '../src/index';
import type { CodeRow, OrgRow, UserRow } from '../src/lib/db';
import { newId, newSlug } from '../src/lib/ids';
import { SESSION_COOKIE, createSession } from '../src/lib/session';
import { DAY } from '../src/lib/time';

// ───────────────────────── env ─────────────────────────

/** Same values as wrangler.jsonc dev vars (+ a fixed test secret). */
export const TEST_VARS = {
  ENVIRONMENT: 'development',
  APP_URL: 'http://localhost:4321',
  API_URL: 'http://localhost:8787',
  SHORT_URL: 'http://localhost:8787',
  COOKIE_DOMAIN: '',
  EMAIL_FROM: 'QRForge <hello@qrforge.example>',
  SUPPORT_EMAIL: 'support@qrforge.example',
  CUSTOM_DOMAIN_TARGET: 'domains.qrforge.example',
  POLAR_SERVER: 'sandbox',
  SESSION_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  ADMIN_EMAILS: 'admin@example.com',
} satisfies Partial<Env>;

export interface TestEnv extends Env {
  /** The underlying Miniflare instance (e.g. mf.getCaches()). */
  mf: Miniflare;
  /** Stops workerd. Call in afterAll. */
  dispose(): Promise<void>;
}

const migrationFiles = import.meta.glob('../migrations/*.sql', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

/** Splits a SQL script into statements (strips `--` comments; respects quotes). */
export function splitSqlStatements(sql: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: string | null = null;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (!quote && ch === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n') i++;
      cur += '\n';
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === ';') {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** Applies every migrations/*.sql file (sorted) to `db`. PRAGMAs are skipped (D1 enforces FKs itself). */
export async function applyMigrations(db: D1Database): Promise<void> {
  const files = Object.keys(migrationFiles).sort();
  for (const file of files) {
    const statements = splitSqlStatements(migrationFiles[file]).filter((s) => !/^PRAGMA\b/i.test(s));
    await db.batch(statements.map((s) => db.prepare(s)));
  }
}

/** Boots Miniflare (in-memory D1 `DB` + R2 `FILES`), applies migrations and returns a full Env. */
export async function createTestEnv(overrides: Partial<Env> = {}): Promise<TestEnv> {
  installCachesPolyfill();
  // Miniflare 5 takes a new options shape; convertV4MiniflareOptions keeps the familiar v4 config.
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: 'export default { fetch() { return new Response("test worker") } }',
      compatibilityDate: '2026-09-01',
      d1Databases: { DB: 'qrforge-test' },
      r2Buckets: ['FILES'],
    }),
  );
  const DB = (await mf.getD1Database('DB')) as unknown as D1Database;
  const FILES = (await mf.getR2Bucket('FILES')) as unknown as R2Bucket;
  await applyMigrations(DB);
  return {
    ...TEST_VARS,
    DB,
    FILES,
    ...overrides,
    mf,
    dispose: () => mf.dispose(),
  } as TestEnv;
}

/** Tables in FK-safe delete order. */
const TABLES = [
  'ticket_messages',
  'tickets',
  'article_vote_totals',
  'rate_daily',
  'scan_daily',
  'blocked_domains',
  'feedback',
  'usage_monthly',
  'scans',
  'qr_codes',
  'domains',
  'design_templates',
  'folders',
  'webhook_events',
  'cron_state',
  'retired_slugs',
  'subscriptions',
  'invites',
  'memberships',
  'orgs',
  'auth_tokens',
  'sessions',
  'users',
];

/** Deletes every row (keeps schema). Use in beforeEach for isolation; also clears the caches polyfill. */
export async function resetDb(env: Env): Promise<void> {
  await env.DB.batch(TABLES.map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
  clearCaches();
}

// ───────────────────────── execution context ─────────────────────────

export interface TestExecutionContext extends ExecutionContext {
  /** Awaits every promise passed to waitUntil (including ones added while flushing). Rethrows the first failure. */
  flush(): Promise<void>;
}

export function createExecutionContext(): TestExecutionContext {
  const pending: Promise<unknown>[] = [];
  const errors: unknown[] = [];
  return {
    waitUntil(promise: Promise<unknown>) {
      pending.push(Promise.resolve(promise).catch((err) => errors.push(err)));
    },
    passThroughOnException() {},
    props: {},
    async flush() {
      while (pending.length) await Promise.all(pending.splice(0));
      if (errors.length) throw errors[0];
    },
  } as unknown as TestExecutionContext;
}

// ───────────────────────── calling the app ─────────────────────────

export interface CallOptions {
  /** JSON body (sets Content-Type). */
  json?: unknown;
  /** Multipart body. */
  formData?: FormData;
  /** Raw body (e.g. webhook payload string). */
  body?: string | ArrayBuffer | Uint8Array;
  /** `qf_session=<token>` or just the raw token. */
  cookie?: string;
  /** Sent as X-Org-Id. */
  orgId?: string;
  headers?: Record<string, string>;
  query?: Record<string, string | number | boolean | undefined | null>;
  /** Fake `request.cf` (country, city, …) for scan tests. */
  cf?: Record<string, unknown>;
  /** Reuse an execution context (otherwise a fresh one is created). */
  ctx?: TestExecutionContext;
  /** Call another Hono app (e.g. a test-only app mounting a middleware) instead of the worker app. */
  app?: { fetch: (req: Request, env: Env, ctx: ExecutionContext) => Response | Promise<Response> };
}

export type TestResponse = Response & {
  /** Await waitUntil work started by this request. */
  flush(): Promise<void>;
  /** All Set-Cookie header values. */
  setCookies: string[];
  /** `qf_session=<token>` from Set-Cookie (null if not set/cleared). */
  sessionCookie: string | null;
};

/**
 * Runs `app.fetch` for METHOD path. `path` may be absolute (`https://q.example.com/abc`) to test host-based routing;
 * relative paths use http://localhost:8787. Redirects are NOT followed.
 */
export async function call(
  env: Env,
  method: string,
  path: string,
  opts: CallOptions = {},
): Promise<TestResponse> {
  const url = new URL(/^https?:\/\//.test(path) ? path : `http://localhost:8787${path}`);
  for (const [k, v] of Object.entries(opts.query ?? {}))
    if (v !== undefined && v !== null) url.searchParams.set(k, String(v));

  const headers = new Headers(opts.headers);
  if (opts.cookie)
    headers.set('Cookie', opts.cookie.includes('=') ? opts.cookie : `${SESSION_COOKIE}=${opts.cookie}`);
  if (opts.orgId) headers.set('X-Org-Id', opts.orgId);
  let body: BodyInit | undefined;
  if (opts.json !== undefined) {
    headers.set('Content-Type', 'application/json');
    body = JSON.stringify(opts.json);
  } else if (opts.formData) {
    body = opts.formData;
  } else if (opts.body !== undefined) {
    body = opts.body as BodyInit;
  }

  const req = new Request(url.toString(), { method, headers, body, redirect: 'manual' });
  if (opts.cf) Object.defineProperty(req, 'cf', { value: opts.cf, enumerable: true });
  const ctx = opts.ctx ?? createExecutionContext();
  const res = (await (opts.app ?? app).fetch(req, env, ctx)) as Response;

  const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  const session = setCookies.find((c) => c.startsWith(`${SESSION_COOKIE}=`));
  const sessionValue = session ? session.split(';')[0] : null;
  return Object.assign(res, {
    flush: () => ctx.flush(),
    setCookies,
    sessionCookie: sessionValue && sessionValue !== `${SESSION_COOKIE}=` ? sessionValue : null,
  });
}

// ───────────────────────── fixtures ─────────────────────────

export interface LoginOptions {
  /** Membership role (default 'owner'). */
  role?: Role;
  /**
   * 'trial' (default): trial_ends_at = now + 7d · 'expired': trial over, no subscription ·
   * PlanId: an active Polar subscription row for that plan (trial already over).
   */
  plan?: PlanId | 'trial' | 'expired';
  /** Admin override (orgs.plan_override). */
  planOverride?: PlanId;
  name?: string;
  isAdmin?: boolean;
  /** Join this org instead of creating a new one (created if it does not exist). */
  orgId?: string;
  orgName?: string;
}

export interface LoginResult {
  /** `qf_session=<token>` — pass as `cookie` to call(). */
  cookie: string;
  token: string;
  userId: string;
  orgId: string;
}

/** Inserts (or reuses) a user, an org + membership and a session directly in D1. */
export async function loginAs(env: Env, email: string, opts: LoginOptions = {}): Promise<LoginResult> {
  const now = Date.now();
  const db = env.DB;
  let user = await db.prepare('SELECT * FROM users WHERE email = ?').bind(email).first<UserRow>();
  if (!user) {
    const id = newId();
    await db
      .prepare(
        'INSERT INTO users (id, email, name, is_admin, created_at, last_login_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .bind(id, email, opts.name ?? email.split('@')[0], opts.isAdmin ? 1 : 0, now, now)
      .run();
    user = (await db.prepare('SELECT * FROM users WHERE id = ?').bind(id).first<UserRow>())!;
  } else if (opts.isAdmin !== undefined) {
    await db
      .prepare('UPDATE users SET is_admin = ? WHERE id = ?')
      .bind(opts.isAdmin ? 1 : 0, user.id)
      .run();
  }

  const plan = opts.plan ?? 'trial';
  const orgId = opts.orgId ?? newId();
  const existingOrg = await db
    .prepare('SELECT id FROM orgs WHERE id = ?')
    .bind(orgId)
    .first<{ id: string }>();
  if (!existingOrg) {
    const trialEndsAt = plan === 'trial' ? now + 7 * DAY : now - DAY;
    await db
      .prepare(
        'INSERT INTO orgs (id, name, trial_ends_at, plan_override, onboarding, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .bind(
        orgId,
        opts.orgName ?? `${user.name ?? email.split('@')[0]}'s workspace`,
        trialEndsAt,
        opts.planOverride ?? null,
        '{}',
        now,
      )
      .run();
    if (plan !== 'trial' && plan !== 'expired') {
      await db
        .prepare(
          `INSERT INTO subscriptions (id, org_id, plan, interval, status, current_period_end, cancel_at_period_end, created_at, updated_at)
           VALUES (?, ?, ?, 'month', 'active', ?, 0, ?, ?)`,
        )
        .bind(`sub_${newId(12)}`, orgId, plan, now + 30 * DAY, now, now)
        .run();
    }
  }
  await db
    .prepare(
      `INSERT INTO memberships (org_id, user_id, role, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (org_id, user_id) DO UPDATE SET role = excluded.role`,
    )
    .bind(orgId, user.id, opts.role ?? 'owner', now)
    .run();

  const { token } = await createSession(env, user.id, 'vitest');
  return { cookie: `${SESSION_COOKIE}=${token}`, token, userId: user.id, orgId };
}

export interface InsertCodeOptions {
  orgId: string;
  type?: CodeRow['type'];
  mode?: CodeRow['mode'];
  content?: unknown;
  name?: string;
  /** Dynamic codes get a random slug unless given. */
  slug?: string | null;
  status?: CodeRow['status'];
  rules?: unknown;
  design?: unknown;
  utm?: unknown;
  pixels?: unknown;
  tags?: string[];
  folderId?: string | null;
  domainId?: string | null;
  deletedAt?: number | null;
  createdBy?: string | null;
}

/** Inserts a code row directly (no validation) and returns it. Default: dynamic URL code → https://example.com. */
export async function insertCode(env: Env, opts: InsertCodeOptions): Promise<CodeRow> {
  const now = Date.now();
  const id = newId();
  const mode = opts.mode ?? 'dynamic';
  const slug = opts.slug !== undefined ? opts.slug : mode === 'dynamic' ? newSlug() : null;
  await env.DB.prepare(
    `INSERT INTO qr_codes (id, org_id, folder_id, name, type, mode, slug, domain_id, content, design, status, rules, utm, pixels,
                           tags, created_by, created_at, updated_at, deleted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      opts.orgId,
      opts.folderId ?? null,
      opts.name ?? 'Test code',
      opts.type ?? 'url',
      mode,
      slug,
      opts.domainId ?? null,
      JSON.stringify(opts.content ?? { url: 'https://example.com' }),
      JSON.stringify(opts.design ?? {}),
      opts.status ?? 'active',
      JSON.stringify(opts.rules ?? {}),
      opts.utm ? JSON.stringify(opts.utm) : null,
      opts.pixels ? JSON.stringify(opts.pixels) : null,
      JSON.stringify(opts.tags ?? []),
      opts.createdBy ?? null,
      now,
      now,
      opts.deletedAt ?? null,
    )
    .run();
  return (await env.DB.prepare('SELECT * FROM qr_codes WHERE id = ?').bind(id).first<CodeRow>())!;
}

/** Reads an org row. */
export async function getOrg(env: Env, orgId: string): Promise<OrgRow | null> {
  return env.DB.prepare('SELECT * FROM orgs WHERE id = ?').bind(orgId).first<OrgRow>();
}

// ───────────────────────── caches.default polyfill ─────────────────────────

class MemoryCache {
  private store = new Map<
    string,
    { body: ArrayBuffer; status: number; headers: [string, string][]; expires: number }
  >();

  private key(req: RequestInfo | URL): string {
    return typeof req === 'string' ? req : req instanceof URL ? req.toString() : req.url;
  }

  async match(req: RequestInfo | URL): Promise<Response | undefined> {
    const hit = this.store.get(this.key(req));
    if (!hit) return undefined;
    if (hit.expires < Date.now()) {
      this.store.delete(this.key(req));
      return undefined;
    }
    return new Response(hit.body.slice(0), { status: hit.status, headers: hit.headers });
  }

  async put(req: RequestInfo | URL, res: Response): Promise<void> {
    const cc = res.headers.get('Cache-Control') ?? '';
    const m = cc.match(/(?:s-maxage|max-age)=(\d+)/);
    const ttl = m ? Number(m[1]) * 1000 : 60_000;
    this.store.set(this.key(req), {
      body: await res.arrayBuffer(),
      status: res.status,
      headers: [...res.headers.entries()],
      expires: Date.now() + ttl,
    });
  }

  async delete(req: RequestInfo | URL): Promise<boolean> {
    return this.store.delete(this.key(req));
  }

  clear(): void {
    this.store.clear();
  }
}

const memoryCaches = new Map<string, MemoryCache>();

/** Node has no `caches` global; the scan path uses `caches.default`. Installs an in-memory implementation once. */
export function installCachesPolyfill(): void {
  const g = globalThis as unknown as { caches?: unknown };
  if (g.caches) return;
  const get = (name: string) => {
    if (!memoryCaches.has(name)) memoryCaches.set(name, new MemoryCache());
    return memoryCaches.get(name)!;
  };
  g.caches = { default: get('default'), open: async (name: string) => get(name) };
}

/** Empties every polyfilled cache (resetDb calls this). */
export function clearCaches(): void {
  for (const c of memoryCaches.values()) c.clear();
}
