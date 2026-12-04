/**
 * Me & org routes (owner: W-AUTH). `meRoutes` is mounted at `/api/me`, `orgRoutes` at `/api/org`
 * (contracts: packages/shared/src/api/me.ts).
 *
 *   GET    /me          → Me
 *   PATCH  /me          {name?, marketingOptIn?} → User
 *   GET    /me/deletion-preview → DeletionPreview  what DELETE /me would do (nothing changes)
 *   DELETE /me          → {ok}  deletes the user. Workspaces where they are the only owner: when other people are
 *                        members, ownership goes to the longest-standing admin (else member); otherwise the workspace
 *                        is deleted with all its data (codes, files in R2, scans, …) after its renewing Polar
 *                        subscriptions are revoked (Polar failure → 502, nothing deleted)
 *   GET    /me/export   → JSON attachment with the user's data and, for every workspace they own or administer, its
 *                        codes (+ their file keys), folders, templates, domains, feedback responses and daily scan
 *                        totals (no secrets, no visitor hashes, no files) — ACCOUNT_EXPORT_ABOUT
 *   POST   /me/join-notices/dismiss {orgId?} → {ok}  acknowledges workspaces joined automatically at sign-in
 *   PATCH  /org         {name?, brandDesign?, onboarding?} → OrgInfo  (name/brand: admin+, onboarding: any member)
 */
import {
  BRAND,
  DismissJoinNoticeInputSchema,
  UpdateMeInputSchema,
  UpdateOrgInputSchema,
  dayKey,
  fileKeysOf,
  hasRole,
  type DeletionPreview,
  type JoinedNotice,
  type Me,
  type OnboardingFlags,
  type OrgSummary,
  type QrTypeId,
  type Role,
  type User,
} from '@qrforge/shared';
import { Hono } from 'hono';
import type { AppEnv, Env } from '../env';
import {
  assertFeature,
  getAuth,
  getOrgContext,
  getUsage,
  loadPlanInfo,
  requireAuth,
  requireOrg,
} from '../lib/context';
import {
  all,
  batch,
  first,
  parseJson,
  run,
  stmt,
  toCode,
  toDomain,
  toFolder,
  toOrgInfo,
  toTemplate,
  toUser,
  type CodeRow,
  type DomainRow,
  type FeedbackRow,
  type FolderRow,
  type InviteRow,
  type OrgRow,
  type SubscriptionRow,
  type TemplateRow,
  type TicketMessageRow,
  type TicketRow,
  type UserRow,
} from '../lib/db';
import { HttpError, forbidden, readJson } from '../lib/http';
import {
  RENEWING_SQL,
  deleteOrgCompletely,
  deleteTicketAttachments,
  eraseUserStatements,
  ticketsOfUser,
} from '../lib/orgs';
import { PolarApiError, polarConfigured, revokeSubscription } from '../lib/polar';
import { enforceRateLimit } from '../lib/ratelimit';
import { RAW_MARGIN_MS, readRollupState, type RollupState } from '../lib/rollup';
import { buildClearSessionCookies } from '../lib/session';
import { deleteUnreferencedFiles, designFileKeys } from '../lib/storage';
import { DAY } from '../lib/time';

export const meRoutes = new Hono<AppEnv>();
export const orgRoutes = new Hono<AppEnv>();

async function loadUser(env: Env, userId: string): Promise<UserRow> {
  const row = await first<UserRow>(env.DB, 'SELECT * FROM users WHERE id = ?', userId);
  if (!row) throw new Error('user vanished');
  return row;
}

// ───────────────────────── GET /me ─────────────────────────

/**
 * GET /api/me → Me (401 without session, 403 when X-Org-Id is not a membership). Allowlisted for expired workspaces:
 * the app needs Me.plan (plan 'none', expiredAt, dataDeletionAt) to show its lock screen.
 */
meRoutes.get('/', requireOrg('viewer', { allowExpired: true }), async (c) => {
  const { user, org, role, plan } = getOrgContext(c);
  const [orgs, usage] = await Promise.all([
    all<{
      id: string;
      name: string;
      role: Role;
      created_at: number;
      join_notice: number;
      inviter_email: string | null;
    }>(
      c.env.DB,
      `SELECT o.id, o.name, m.role, m.created_at, m.join_notice, u.email AS inviter_email
         FROM memberships m JOIN orgs o ON o.id = m.org_id LEFT JOIN users u ON u.id = m.invited_by
        WHERE m.user_id = ? ORDER BY m.created_at ASC, o.name ASC`,
      user.id,
    ),
    getUsage(c.env.DB, org.id),
  ]);
  // Workspaces joined automatically at sign-in (pending invites) that the user has not acknowledged yet.
  const joinedNotices: JoinedNotice[] = orgs
    .filter((o) => o.join_notice === 1)
    .map((o) => ({
      orgId: o.id,
      orgName: o.name,
      role: o.role,
      invitedByEmail: o.inviter_email,
      joinedAt: o.created_at,
    }));
  const me: Me = {
    user: toUser(user, c.env.ADMIN_EMAILS),
    org: toOrgInfo(org),
    role,
    orgs: orgs.map((o): OrgSummary => ({ id: o.id, name: o.name, role: o.role })),
    plan,
    usage,
    joinedNotices,
  };
  return c.json(me);
});

// ───────────────────────── POST /me/join-notices/dismiss ─────────────────────────

meRoutes.post('/join-notices/dismiss', requireAuth, async (c) => {
  const { user } = getAuth(c);
  const { orgId } = await readJson(c, DismissJoinNoticeInputSchema);
  if (orgId) {
    await run(c.env.DB, 'UPDATE memberships SET join_notice = 0 WHERE user_id = ? AND org_id = ?', user.id, orgId);
  } else {
    await run(c.env.DB, 'UPDATE memberships SET join_notice = 0 WHERE user_id = ? AND join_notice = 1', user.id);
  }
  return c.json({ ok: true as const });
});

// ───────────────────────── PATCH /me ─────────────────────────

meRoutes.patch('/', requireAuth, async (c) => {
  const { user } = getAuth(c);
  const input = await readJson(c, UpdateMeInputSchema);
  const sets: string[] = [];
  const params: (string | number)[] = [];
  if (input.name !== undefined) {
    sets.push('name = ?');
    params.push(input.name);
  }
  if (input.marketingOptIn !== undefined) {
    sets.push('marketing_opt_in = ?');
    params.push(input.marketingOptIn ? 1 : 0);
  }
  if (sets.length) await run(c.env.DB, `UPDATE users SET ${sets.join(', ')} WHERE id = ?`, ...params, user.id);
  const body: User = toUser(await loadUser(c.env, user.id), c.env.ADMIN_EMAILS);
  return c.json(body);
});

// ───────────────────────── DELETE /me ─────────────────────────

/** Orgs where `userId` is an owner and nobody else is. */
async function soleOwnedOrgs(env: Env, userId: string): Promise<OrgRow[]> {
  return all<OrgRow>(
    env.DB,
    `SELECT o.* FROM memberships m JOIN orgs o ON o.id = m.org_id
      WHERE m.user_id = ?1 AND m.role = 'owner'
        AND NOT EXISTS (SELECT 1 FROM memberships m2
                         WHERE m2.org_id = m.org_id AND m2.role = 'owner' AND m2.user_id <> ?1)`,
    userId,
  );
}

/**
 * Successor of a leaving sole owner: the longest-standing admin, else the longest-standing member.
 * SQL fragment selecting their user_id; params ?1 = org id, ?2 = leaving user id.
 */
const SUCCESSOR_SQL = `SELECT m.user_id FROM memberships m
  WHERE m.org_id = ?1 AND m.user_id <> ?2
  ORDER BY CASE m.role WHEN 'admin' THEN 0 ELSE 1 END, m.created_at ASC, m.user_id ASC LIMIT 1`;

export interface AccountDeletionPlan {
  /** Workspaces with nobody else in them: deleted (renewing subscriptions revoked first). */
  deleted: { org: OrgRow; codes: number; subscriptions: SubscriptionRow[] }[];
  /** Workspaces with other members: ownership moves to `newOwner`. */
  transferred: { org: OrgRow; newOwner: { userId: string; email: string } }[];
}

/** What deleting `userId` does to the workspaces they solely own (read-only). */
export async function planAccountDeletion(env: Env, userId: string): Promise<AccountDeletionPlan> {
  const db = env.DB;
  const owned = await soleOwnedOrgs(env, userId);
  const plan: AccountDeletionPlan = { deleted: [], transferred: [] };
  if (owned.length === 0) return plan;

  const results = await batch(
    db,
    owned.flatMap((org) => [
      stmt(
        db,
        `SELECT u.id AS user_id, u.email FROM users u WHERE u.id = (${SUCCESSOR_SQL})`,
        org.id,
        userId,
      ),
      stmt(db, 'SELECT COUNT(*) AS n FROM qr_codes WHERE org_id = ? AND deleted_at IS NULL', org.id),
      stmt(db, `SELECT * FROM subscriptions WHERE org_id = ? AND ${RENEWING_SQL} ORDER BY created_at`, org.id),
    ]),
  );
  owned.forEach((org, i) => {
    const successor = results[i * 3]?.results?.[0] as { user_id: string; email: string } | undefined;
    if (successor) {
      plan.transferred.push({ org, newOwner: { userId: successor.user_id, email: successor.email } });
      return;
    }
    const codes = (results[i * 3 + 1]?.results?.[0] as { n: number } | undefined)?.n ?? 0;
    const subscriptions = (results[i * 3 + 2]?.results ?? []) as SubscriptionRow[];
    plan.deleted.push({ org, codes, subscriptions });
  });
  return plan;
}

meRoutes.get('/deletion-preview', requireAuth, async (c) => {
  const { user } = getAuth(c);
  const plan = await planAccountDeletion(c.env, user.id);
  // A handed-over workspace whose plan has ended stays locked, and is deleted after its last day kept (TRUTH-11).
  const now = Date.now();
  const plans = await Promise.all(plan.transferred.map((t) => loadPlanInfo(c.env.DB, t.org, now)));
  const body: DeletionPreview = {
    workspacesDeleted: plan.deleted.map((d) => ({ id: d.org.id, name: d.org.name, codes: d.codes })),
    workspacesTransferred: plan.transferred.map((t, i) => {
      const ended = plans[i].plan === 'none';
      return {
        id: t.org.id,
        name: t.org.name,
        newOwnerEmail: t.newOwner.email,
        planEnded: ended,
        dataKeptUntil: ended ? (plans[i].dataKeptUntil ?? null) : null,
        dataDeletionAt: ended ? plans[i].dataDeletionAt : null,
      };
    }),
    subscriptionsCancelled: plan.deleted.reduce((n, d) => n + d.subscriptions.length, 0),
  };
  return c.json(body);
});

/**
 * Deletes the signed-in user. Workspaces where they are the only owner either move to a new owner (other members
 * exist) or are deleted with all their data. Renewing subscriptions of deleted workspaces are revoked at Polar
 * FIRST, so nobody keeps being billed for a deleted account; if Polar can't be reached nothing is deleted (502).
 */
meRoutes.delete('/', requireAuth, async (c) => {
  const { user } = getAuth(c);
  const db = c.env.DB;
  const plan = await planAccountDeletion(c.env, user.id);

  const toRevoke = plan.deleted.flatMap((d) => d.subscriptions);
  if (toRevoke.length) {
    if (!polarConfigured(c.env)) {
      console.warn(
        `[me] POLAR_ACCESS_TOKEN is not set: ${toRevoke.length} subscription(s) of user ${user.id} were not revoked at Polar`,
      );
    } else {
      for (const sub of toRevoke) {
        try {
          await revokeSubscription(c.env, sub.id);
        } catch (err) {
          console.error(
            `[me] revoking subscription ${sub.id} failed`,
            err instanceof PolarApiError ? `${err.status} ${err.body.slice(0, 300)}` : err,
          );
          throw new HttpError(
            'internal',
            "We couldn't cancel your subscription with our payment provider, so nothing was deleted. Please try again in a few minutes, or contact support.",
            { status: 502 },
          );
        }
        // Record it right away: a retry after a later failure must not look renewing any more.
        await run(
          db,
          `UPDATE subscriptions SET status = 'revoked', updated_at = ? WHERE id = ?`,
          Date.now(),
          sub.id,
        );
      }
    }
  }

  for (const { org } of plan.deleted) await deleteOrgCompletely(c.env, org.id);

  // Support tickets (and their attachments) belong to the person, not the workspace: erase them too.
  const tickets = await ticketsOfUser(db, user);
  await deleteTicketAttachments(
    c.env,
    tickets.map((t) => t.attachment_key).filter((k): k is string => !!k),
  );

  await batch(db, [
    // Hand over workspaces that still have members (successor picked again inside the transaction). Must run
    // before the user's own memberships are deleted below.
    ...plan.transferred.map(({ org }) =>
      stmt(
        db,
        `UPDATE memberships SET role = 'owner' WHERE org_id = ?1 AND user_id = (${SUCCESSOR_SQL})`,
        org.id,
        user.id,
      ),
    ),
    ...eraseUserStatements(
      db,
      user,
      tickets.map((t) => t.id),
    ),
  ]);

  for (const v of buildClearSessionCookies(c.env)) c.header('Set-Cookie', v, { append: true });
  return c.json({ ok: true as const });
});

// ───────────────────────── GET /me/export ─────────────────────────

/** What the export contains, written into the file for whoever reads it (and quoted by the expiry emails). */
export const ACCOUNT_EXPORT_ABOUT =
  'Your profile, workspace memberships and support tickets, plus every workspace where you are owner or admin: its ' +
  'codes (each with the keys of the uploaded files it uses), folders, templates, domains, feedback responses, daily ' +
  'scan totals, members, invites and subscriptions. Uploaded files, raw scan details and visitor data are not ' +
  'included; no passwords, tokens or payment details either.';

/**
 * Export shape (GET /me/export, TRUTH-03). Secrets never appear: no token/session hashes, invite token ids, password
 * hashes, Google sub, Polar ids; no visitor hashes.
 */
export interface AccountExport {
  exportedAt: string;
  service: string;
  about: string;
  user: User & { lastLoginAt: number | null; googleLinked: boolean };
  memberships: { orgId: string; orgName: string; role: Role; joinedAt: number }[];
  /** Every workspace where the user is owner or admin (the people who manage it and get its expiry emails). */
  workspaces: {
    id: string;
    name: string;
    /** The exporting user's role in it. */
    role: Role;
    createdAt: number;
    trialEndsAt: number | null;
    planOverride: string | null;
    brandDesign: unknown;
    onboarding: OnboardingFlags;
    members: { email: string; name: string | null; role: Role; joinedAt: number }[];
    invites: { email: string; role: string; createdAt: number; expiresAt: number; acceptedAt: number | null }[];
    /** Codes (trash included); `fileKeys` = the R2 keys of the uploaded files each one uses (files are not included). */
    codes: (ReturnType<typeof toCode> & { fileKeys: string[] })[];
    folders: ReturnType<typeof toFolder>[];
    templates: ReturnType<typeof toTemplate>[];
    domains: ReturnType<typeof toDomain>[];
    subscriptions: {
      plan: string;
      interval: string;
      status: string;
      currentPeriodEnd: number | null;
      cancelAtPeriodEnd: boolean;
      createdAt: number;
      updatedAt: number;
    }[];
    /** Responses to feedback-type landing pages. */
    feedback: {
      id: string;
      codeId: string;
      rating: number;
      comment: string | null;
      email: string | null;
      createdAt: number;
    }[];
    /** Scans per code and UTC day ('YYYY-MM-DD'): the daily rollups plus the raw scans not rolled up yet (today). */
    scansDaily: { codeId: string; day: string; total: number; unique: number }[];
  }[];
  tickets: {
    id: string;
    topic: string;
    status: string;
    priority: string;
    name: string;
    email: string;
    codeLink: string | null;
    message: string;
    createdAt: number;
    updatedAt: number;
    messages: { author: string; body: string; createdAt: number }[];
  }[];
}

/** R2 keys of the uploaded files a code uses (content files + design logo), inside its own workspace's prefix. */
function codeFileKeys(row: CodeRow): string[] {
  const keys = [
    ...fileKeysOf(row.type as QrTypeId, parseJson<unknown>(row.content, {})),
    ...designFileKeys(parseJson<unknown>(row.design, null)),
  ];
  return [...new Set(keys.filter((k) => k.startsWith(`o/${row.org_id}/`)))].sort();
}

/**
 * Scans per code and UTC day of one workspace: the daily rollups (scan_daily) plus the raw scans that are not rolled
 * up yet (normally today's), summed per code and day. Totals only: no visitor hashes, no per-scan details.
 */
async function dailyScanTotals(
  db: D1Database,
  orgId: string,
  rollup: RollupState,
): Promise<AccountExport['workspaces'][number]['scansDaily']> {
  const [rolled, raw] = await Promise.all([
    rollup.id > 0
      ? all<{ code_id: string; day: number; total: number; uniq: number }>(
          db,
          'SELECT code_id, day, total, uniq FROM scan_daily WHERE org_id = ?',
          orgId,
        )
      : Promise.resolve([]),
    all<{ code_id: string; day: number; total: number; uniq: number }>(
      db,
      `SELECT code_id, ts / ${DAY} AS day, COUNT(*) AS total, COALESCE(SUM(is_unique), 0) AS uniq
         FROM scans WHERE org_id = ? AND ts >= ? AND id > ? GROUP BY code_id, day`,
      orgId,
      rollup.ts > 0 ? rollup.ts - RAW_MARGIN_MS : 0,
      rollup.id,
    ),
  ]);
  const byKey = new Map<string, { codeId: string; day: number; total: number; unique: number }>();
  for (const r of [...rolled, ...raw]) {
    const key = `${r.day}|${r.code_id}`;
    const cur = byKey.get(key) ?? { codeId: r.code_id, day: r.day, total: 0, unique: 0 };
    cur.total += r.total;
    cur.unique += r.uniq;
    byKey.set(key, cur);
  }
  return [...byKey.values()]
    .sort((a, b) => a.day - b.day || a.codeId.localeCompare(b.codeId))
    .map((r) => ({ codeId: r.codeId, day: dayKey(r.day * DAY), total: r.total, unique: r.unique }));
}

export async function buildAccountExport(env: Env, user: UserRow): Promise<AccountExport> {
  const db = env.DB;
  const memberships = await all<{ org_id: string; name: string; role: Role; created_at: number }>(
    db,
    `SELECT m.org_id, o.name, m.role, m.created_at FROM memberships m JOIN orgs o ON o.id = m.org_id
      WHERE m.user_id = ? ORDER BY m.created_at ASC`,
    user.id,
  );

  const workspaces: AccountExport['workspaces'] = [];
  const managed = memberships.filter((x) => hasRole(x.role, 'admin'));
  const rollup = managed.length ? await readRollupState(db) : null;
  for (const m of managed) {
    const org = await first<OrgRow>(db, 'SELECT * FROM orgs WHERE id = ?', m.org_id);
    if (!org) continue;
    const [members, invites, codes, folders, templates, domains, subs, feedback, scansDaily] = await Promise.all([
      all<{ email: string; name: string | null; role: Role; created_at: number }>(
        db,
        `SELECT u.email, u.name, m.role, m.created_at FROM memberships m JOIN users u ON u.id = m.user_id
          WHERE m.org_id = ? ORDER BY m.created_at ASC`,
        org.id,
      ),
      all<InviteRow>(db, 'SELECT * FROM invites WHERE org_id = ? ORDER BY created_at ASC', org.id),
      all<CodeRow>(db, 'SELECT * FROM qr_codes WHERE org_id = ? ORDER BY created_at ASC', org.id),
      all<FolderRow & { code_count: number }>(
        db,
        `SELECT f.*, (SELECT COUNT(*) FROM qr_codes c WHERE c.folder_id = f.id AND c.deleted_at IS NULL) AS code_count
           FROM folders f WHERE f.org_id = ? ORDER BY f.created_at ASC`,
        org.id,
      ),
      all<TemplateRow>(db, 'SELECT * FROM design_templates WHERE org_id = ? ORDER BY created_at ASC', org.id),
      all<DomainRow>(db, 'SELECT * FROM domains WHERE org_id = ? ORDER BY created_at ASC', org.id),
      all<SubscriptionRow>(db, 'SELECT * FROM subscriptions WHERE org_id = ? ORDER BY created_at ASC', org.id),
      all<FeedbackRow>(db, 'SELECT * FROM feedback WHERE org_id = ? ORDER BY created_at ASC, id ASC', org.id),
      dailyScanTotals(db, org.id, rollup!),
    ]);
    const hostById = new Map(domains.map((d) => [d.id, d.hostname]));
    const info = toOrgInfo(org);
    workspaces.push({
      id: org.id,
      name: org.name,
      role: m.role,
      createdAt: org.created_at,
      trialEndsAt: org.trial_ends_at,
      planOverride: org.plan_override,
      brandDesign: info.brandDesign,
      onboarding: info.onboarding,
      members: members.map((x) => ({ email: x.email, name: x.name, role: x.role, joinedAt: x.created_at })),
      // invites.id is the SHA-256 of the emailed token → never exported.
      invites: invites.map((i) => ({
        email: i.email,
        role: i.role,
        createdAt: i.created_at,
        expiresAt: i.expires_at,
        acceptedAt: i.accepted_at,
      })),
      // toCode exposes public rules only (passwordHash → hasPassword).
      codes: codes.map((row) => ({
        ...toCode(row, { shortBase: env.SHORT_URL, domainHostname: row.domain_id ? hostById.get(row.domain_id) : null }),
        fileKeys: codeFileKeys(row),
      })),
      folders: folders.map(toFolder),
      templates: templates.map(toTemplate),
      domains: domains.map(toDomain),
      subscriptions: subs.map((s) => ({
        plan: s.plan,
        interval: s.interval,
        status: s.status,
        currentPeriodEnd: s.current_period_end,
        cancelAtPeriodEnd: !!s.cancel_at_period_end,
        createdAt: s.created_at,
        updatedAt: s.updated_at,
      })),
      feedback: feedback.map((f) => ({
        id: f.id,
        codeId: f.code_id,
        rating: f.rating,
        comment: f.comment,
        email: f.email,
        createdAt: f.created_at,
      })),
      scansDaily,
    });
  }

  const tickets = await all<TicketRow>(
    db,
    'SELECT * FROM tickets WHERE user_id = ? OR lower(email) = ? ORDER BY created_at ASC',
    user.id,
    user.email.toLowerCase(),
  );
  const messages = tickets.length
    ? await all<TicketMessageRow>(
        db,
        `SELECT * FROM ticket_messages WHERE ticket_id IN (${tickets.map(() => '?').join(',')})
          ORDER BY created_at ASC`,
        ...tickets.map((t) => t.id),
      )
    : [];

  return {
    exportedAt: new Date().toISOString(),
    service: BRAND.name,
    about: ACCOUNT_EXPORT_ABOUT,
    user: {
      ...toUser(user, env.ADMIN_EMAILS),
      lastLoginAt: user.last_login_at,
      googleLinked: !!user.google_sub,
    },
    memberships: memberships.map((m) => ({
      orgId: m.org_id,
      orgName: m.name,
      role: m.role,
      joinedAt: m.created_at,
    })),
    workspaces,
    tickets: tickets.map((t) => ({
      id: t.id,
      topic: t.topic,
      status: t.status,
      priority: t.priority,
      name: t.name,
      email: t.email,
      codeLink: t.code_link,
      message: t.message,
      createdAt: t.created_at,
      updatedAt: t.updated_at,
      messages: messages
        .filter((msg) => msg.ticket_id === t.id)
        .map((msg) => ({ author: msg.author, body: msg.body, createdAt: msg.created_at })),
    })),
  };
}

meRoutes.get('/export', requireAuth, async (c) => {
  const { user } = getAuth(c);
  // Exports are heavy-ish; 30/min per user is plenty for humans.
  await enforceRateLimit(c, 'public', `export:${user.id}`);
  const data = await buildAccountExport(c.env, user);
  const day = new Date().toISOString().slice(0, 10);
  const slug = BRAND.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return new Response(JSON.stringify(data, null, 2), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="${slug}-export-${day}.json"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
});

// ───────────────────────── PATCH /org ─────────────────────────

/**
 * Workspace settings. `name` and `brandDesign` need admin+; `onboarding` flags can be set by any member and are
 * merged into the stored flags (only provided keys change).
 */
orgRoutes.patch('/', requireOrg('viewer'), async (c) => {
  const { org, role, plan } = getOrgContext(c);
  const input = await readJson(c, UpdateOrgInputSchema);

  if ((input.name !== undefined || input.brandDesign !== undefined) && !hasRole(role, 'admin')) {
    throw forbidden('Only admins and owners can change workspace settings.');
  }
  // Saving a brand kit is a "templates" feature (all paid plans + trial); clearing it is always allowed.
  if (input.brandDesign) assertFeature(plan, 'templates');

  const sets: string[] = [];
  const params: (string | null)[] = [];
  if (input.name !== undefined) {
    sets.push('name = ?');
    params.push(input.name);
  }
  if (input.brandDesign !== undefined) {
    sets.push('brand_design = ?');
    params.push(input.brandDesign === null ? null : JSON.stringify(input.brandDesign));
  }
  if (input.onboarding !== undefined) {
    // json_patch merges atomically in SQL, so two tabs marking different flags never overwrite each other.
    const flags: OnboardingFlags = {};
    for (const [k, v] of Object.entries(input.onboarding)) {
      if (typeof v === 'boolean') flags[k as keyof OnboardingFlags] = v;
    }
    sets.push(`onboarding = json_patch(CASE WHEN json_valid(onboarding) THEN onboarding ELSE '{}' END, ?)`);
    params.push(JSON.stringify(flags));
  }
  if (sets.length) await run(c.env.DB, `UPDATE orgs SET ${sets.join(', ')} WHERE id = ?`, ...params, org.id);

  // A replaced or removed brand-kit logo is deleted once nothing else (codes, templates) uses it.
  if (input.brandDesign !== undefined) {
    const previous = designFileKeys(parseJson<unknown>(org.brand_design, null));
    const next = new Set(designFileKeys(input.brandDesign));
    const dropped = previous.filter((k) => !next.has(k));
    if (dropped.length) await deleteUnreferencedFiles(c.env, org.id, dropped);
  }

  const updated = await first<OrgRow>(c.env.DB, 'SELECT * FROM orgs WHERE id = ?', org.id);
  return c.json(toOrgInfo(updated ?? org));
});
