/**
 * The expired-workspace API lock, table-driven over EVERY registered /api route (read from the app itself, so a route
 * added later is covered automatically): for a workspace whose plan has ended each route answers 402
 * `{ error: { code: 'plan_expired', message: PLAN_EXPIRED_MESSAGE } }` unless it is on the shared allowlist
 * (EXPIRED_WORKSPACE_ALLOWED_API), and an allowlisted route never does; for an active workspace no route does.
 */
import { PLAN_EXPIRED_MESSAGE, isAllowedWhenExpired } from '@qrforge/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../src/index';
import { call, createTestEnv, loginAs, resetDb, type LoginResult, type TestEnv } from './helpers';

let env: TestEnv;
let expired: LoginResult;
let active: LoginResult;
beforeAll(async () => {
  env = await createTestEnv();
  await resetDb(env);
  // Shared callers: a locked route never gets past the lock, so it can't change their state.
  expired = await loginAs(env, 'locked-owner@example.com', { plan: 'expired' });
  active = await loginAs(env, 'active-owner@example.com');
});
afterAll(async () => {
  await env?.dispose();
});

/** Every registered /api route (method + path pattern), deduplicated; middleware-only entries skipped. */
function apiRoutes(): [string, string][] {
  const seen = new Set<string>();
  const out: [string, string][] = [];
  for (const r of app.routes) {
    if (r.method === 'ALL' || !r.path.startsWith('/api/')) continue;
    const key = `${r.method} ${r.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push([r.method, r.path]);
  }
  return out;
}

const ROUTES = apiRoutes();

/** Routes that end the caller's session or account when they are allowed through: they get a fresh caller. */
const DESTRUCTIVE = new Set(['DELETE /api/me', 'POST /api/auth/logout']);

/** Concrete paths for a pattern: `:userId` both as the caller (leaving) and as someone else; other params dummies. */
function concretePaths(pattern: string, self: string): string[] {
  const fill = (p: string) => p.replace(/:[A-Za-z]+(\{[^}]*\})?/g, 'x1Ab9');
  if (pattern.includes(':userId')) {
    return [fill(pattern.replace(':userId', self)), fill(pattern.replace(':userId', 'someone-else'))];
  }
  return [fill(pattern)];
}

let seq = 0;

async function callerFor(kind: 'expired' | 'active', method: string, pattern: string): Promise<LoginResult> {
  if (!DESTRUCTIVE.has(`${method} ${pattern}`)) return kind === 'expired' ? expired : active;
  return loginAs(env, `fresh${++seq}@example.com`, { plan: kind === 'expired' ? 'expired' : 'trial' });
}

describe('expired workspace: every API route', () => {
  it('reads the route table from the app', () => {
    expect(ROUTES.length).toBeGreaterThan(60);
    expect(ROUTES).toContainEqual(['GET', '/api/codes']);
    expect(ROUTES).toContainEqual(['GET', '/api/me']);
    expect(ROUTES).toContainEqual(['DELETE', '/api/team/members/:userId']);
  });

  it.each(ROUTES)('%s %s', async (method, pattern) => {
    for (const kind of ['expired', 'active'] as const) {
      const auth = await callerFor(kind, method, pattern);
      for (const path of concretePaths(pattern, auth.userId)) {
        const res = await call(env, method, path, {
          cookie: auth.cookie,
          json: ['POST', 'PATCH', 'PUT'].includes(method) ? {} : undefined,
        });
        const text = await res.text();
        const label = `${kind} workspace: ${method} ${path} → ${res.status} ${text.slice(0, 160)}`;
        if (kind === 'expired' && !isAllowedWhenExpired(method, path, auth.userId)) {
          expect(res.status, label).toBe(402);
          expect(JSON.parse(text), label).toEqual({
            error: { code: 'plan_expired', message: PLAN_EXPIRED_MESSAGE },
          });
        } else {
          expect(text, label).not.toContain('plan_expired');
        }
      }
    }
  });
});
