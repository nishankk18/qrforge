/**
 * Team routes (owner: W-AUTH). Contracts: packages/shared/src/api/me.ts.
 *
 * `teamRoutes` at `/api/team`:
 *   GET    /                    → TeamResponse (any member)
 *   POST   /invites             {email, role} → CreateInviteResponse (admin+, seats incl. pending invites)
 *   DELETE /invites/:id         → {ok} (admin+, id = invites.public_id)
 *   PATCH  /members/:userId     {role} → TeamMember (admin+; see rules below)
 *   DELETE /members/:userId     → {ok} (admin+, or anyone removing themselves = leave)
 * `inviteRoutes` at `/api/invites`:
 *   POST   /accept              {token} → {orgId} (signed in; the account email must match the invite email)
 *
 * Expired workspace (plan 'none'): GET / and leaving (DELETE /members/<own id>) keep working, everything else answers
 * 402 plan_expired (requireOrg's lock). Accepting an invite is account-level and always works.
 *
 * Role rules:
 * - Only an owner can change an owner's role or remove an owner.
 * - Only an owner can make someone owner. Doing so transfers ownership: the target becomes owner and the acting
 *   owner becomes admin (packages/shared/src/api/me.ts).
 * - A workspace always keeps at least one owner (no demoting / removing / leaving as the last owner).
 */
import {
  AcceptInviteInputSchema,
  CreateInviteInputSchema,
  INVITE_TTL_MS,
  ROLE_RANK,
  UpdateMemberInputSchema,
  hasRole,
  trimTrailingSlashes,
  type AcceptInviteResponse,
  type CreateInviteResponse,
  type Role,
  type TeamMember,
  type TeamResponse,
} from '@qrforge/shared';
import { Hono, type Context } from 'hono';
import { inviteEmail } from '../emails';
import { isDev, type AppEnv, type Env } from '../env';
import { getAuth, getOrgContext, getUsage, requireAuth, requireOrg } from '../lib/context';
import { sha256Hex } from '../lib/crypto';
import { all, batch, changes, first, run, stmt, toInvite, type InviteRow, type UserRow } from '../lib/db';
import { sendEmailOrThrow } from '../lib/email';
import { HttpError, conflict, forbidden, notFound, planLimit, readJson } from '../lib/http';
import { newId, randomToken } from '../lib/ids';
import { assertCanAddSeats } from '../lib/limits';
import { takeDaily } from '../lib/daily';
import { enforceRateLimit } from '../lib/ratelimit';

/**
 * Invitation emails a workspace may send per UTC day (trial workspaces: fewer). Counted when sent, so revoking and
 * re-inviting does not reset it — invites go to any address from our domain, and trials cost nothing to create.
 */
export const INVITES_PER_DAY = 25;
export const TRIAL_INVITES_PER_DAY = 10;

export const teamRoutes = new Hono<AppEnv>();
export const inviteRoutes = new Hono<AppEnv>();

interface MemberRow {
  user_id: string;
  email: string;
  name: string | null;
  role: Role;
  created_at: number;
}

function toTeamMember(row: MemberRow): TeamMember {
  return { userId: row.user_id, email: row.email, name: row.name, role: row.role, createdAt: row.created_at };
}

async function getMember(env: Env, orgId: string, userId: string): Promise<MemberRow | null> {
  return first<MemberRow>(
    env.DB,
    `SELECT m.user_id, u.email, u.name, m.role, m.created_at FROM memberships m JOIN users u ON u.id = m.user_id
      WHERE m.org_id = ? AND m.user_id = ?`,
    orgId,
    userId,
  );
}

async function countOwners(env: Env, orgId: string): Promise<number> {
  const row = await first<{ n: number }>(
    env.DB,
    "SELECT COUNT(*) AS n FROM memberships WHERE org_id = ? AND role = 'owner'",
    orgId,
  );
  return row?.n ?? 0;
}

/** `an***@example.com` — enough to recognise the address without disclosing it fully. */
export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!domain) return '***';
  return `${local.slice(0, Math.min(2, local.length))}***@${domain}`;
}

function inviteLink(env: Env, token: string): string {
  return `${trimTrailingSlashes(env.APP_URL)}/app/invite?token=${encodeURIComponent(token)}`;
}

const userIdParam = (raw: string): string => {
  if (!raw || raw.length > 64) throw notFound('That person is not in this workspace.');
  return raw;
};

// ───────────────────────── GET /team ─────────────────────────

// Read-only list: stays available in an expired workspace (members can see who is in it, and leave).
teamRoutes.get('/', requireOrg('viewer', { allowExpired: true }), async (c) => {
  const { org, plan } = getOrgContext(c);
  const now = Date.now();
  const [members, invites, usage] = await Promise.all([
    all<MemberRow>(
      c.env.DB,
      `SELECT m.user_id, u.email, u.name, m.role, m.created_at FROM memberships m JOIN users u ON u.id = m.user_id
        WHERE m.org_id = ? ORDER BY m.created_at ASC, u.email ASC`,
      org.id,
    ),
    all<InviteRow>(
      c.env.DB,
      `SELECT * FROM invites WHERE org_id = ? AND accepted_at IS NULL AND expires_at > ?
        ORDER BY created_at ASC`,
      org.id,
      now,
    ),
    getUsage(c.env.DB, org.id, now),
  ]);
  // Owners first, then by rank, then join date.
  members.sort((a, b) => ROLE_RANK[b.role] - ROLE_RANK[a.role] || a.created_at - b.created_at);
  const body: TeamResponse = {
    members: members.map(toTeamMember),
    invites: invites.map(toInvite),
    seats: { used: usage.seats, limit: plan.limits.seats },
  };
  return c.json(body);
});

// ───────────────────────── invites ─────────────────────────

teamRoutes.post('/invites', requireOrg('admin'), async (c) => {
  const { user, org, plan } = getOrgContext(c);
  const input = await readJson(c, CreateInviteInputSchema);
  // Invites send email: cap per workspace to stop the endpoint being used for spam.
  await enforceRateLimit(c, 'public', `invite:${org.id}`);
  const db = c.env.DB;
  const now = Date.now();

  const existingMember = await first<{ user_id: string }>(
    db,
    `SELECT m.user_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = ? AND u.email = ?`,
    org.id,
    input.email,
  );
  if (existingMember) throw conflict(`${input.email} is already in this workspace.`);

  const pending = await first<{ id: string }>(
    db,
    'SELECT id FROM invites WHERE org_id = ? AND email = ? AND accepted_at IS NULL AND expires_at > ?',
    org.id,
    input.email,
    now,
  );
  if (pending) throw conflict(`${input.email} already has a pending invitation. Revoke it to send a new one.`);

  // Seats = members + pending invites (402 plan_limit / plan_expired).
  await assertCanAddSeats(db, org.id, plan, 1);

  const dailyCap = plan.source === 'trial' ? TRIAL_INVITES_PER_DAY : INVITES_PER_DAY;
  if (!(await takeDaily(db, `invite:org:${org.id}`, dailyCap, 1, now))) {
    throw new HttpError('rate_limited', `This workspace has sent ${dailyCap} invitations today. Try again tomorrow.`);
  }

  // Expired or stale invites for this address are replaced by the new one.
  await run(db, 'DELETE FROM invites WHERE org_id = ? AND email = ? AND accepted_at IS NULL', org.id, input.email);

  const token = randomToken();
  const id = await sha256Hex(token);
  const publicId = newId();
  const expiresAt = now + INVITE_TTL_MS;
  const limit = plan.limits.seats;
  // Conditional insert guards against two admins inviting at the same moment (seat count and duplicate email are
  // re-checked inside the same statement).
  const inserted = await run(
    db,
    `INSERT INTO invites (id, public_id, org_id, email, role, invited_by, expires_at, created_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
      WHERE NOT EXISTS (SELECT 1 FROM invites WHERE org_id = ?3 AND email = ?4 AND accepted_at IS NULL AND expires_at > ?8)
        AND (?9 IS NULL OR
             (SELECT COUNT(*) FROM memberships WHERE org_id = ?3) +
             (SELECT COUNT(*) FROM invites WHERE org_id = ?3 AND accepted_at IS NULL AND expires_at > ?8) < ?9)`,
    id,
    publicId,
    org.id,
    input.email,
    input.role,
    user.id,
    expiresAt,
    now,
    limit,
  );
  if (changes(inserted) === 0) {
    const usage = await getUsage(db, org.id, now);
    if (limit !== null && usage.seats >= limit) {
      throw planLimit('seats', 'All seats on your plan are taken. Upgrade to invite more people.');
    }
    throw conflict(`${input.email} already has a pending invitation.`);
  }

  const link = inviteLink(c.env, token);
  try {
    await sendEmailOrThrow(
      c.env,
      {
        ...inviteEmail({
          url: link,
          orgName: org.name,
          inviterEmail: user.email,
          inviterName: user.name,
          role: input.role,
        }),
        to: input.email,
        replyTo: user.email,
        tags: [{ name: 'category', value: 'invite' }],
        priority: 'standard',
      },
      'We could not send the invitation email. Please try again in a minute.',
    );
  } catch (err) {
    // The invite was never delivered: remove it so it does not hold a seat.
    await run(db, 'DELETE FROM invites WHERE id = ?', id).catch(() => undefined);
    throw err;
  }

  // Onboarding checklist: "Invite your team".
  await run(
    db,
    `UPDATE orgs SET onboarding = json_set(CASE WHEN json_valid(onboarding) THEN onboarding ELSE '{}' END,
                                         '$.invitedTeam', json('true'))
      WHERE id = ?`,
    org.id,
  ).catch((err) => console.error('[team] onboarding flag', err));

  const body: CreateInviteResponse = { id: publicId, email: input.email, role: input.role, expiresAt };
  if (isDev(c.env)) body.devLink = link;
  return c.json(body, 201);
});

teamRoutes.delete('/invites/:id', requireOrg('admin'), async (c) => {
  const { org } = getOrgContext(c);
  const publicId = c.req.param('id');
  if (!publicId || publicId.length > 64) throw notFound('Invitation not found.');
  const res = await run(
    c.env.DB,
    'DELETE FROM invites WHERE public_id = ? AND org_id = ? AND accepted_at IS NULL',
    publicId,
    org.id,
  );
  if (changes(res) === 0) throw notFound('Invitation not found.');
  return c.json({ ok: true as const });
});

inviteRoutes.post('/accept', requireAuth, async (c) => {
  const { user } = getAuth(c);
  await enforceRateLimit(c, 'public', `invite-accept:${user.id}`);
  const input = await readJson(c, AcceptInviteInputSchema);
  const db = c.env.DB;
  const now = Date.now();

  const invite = await first<InviteRow>(db, 'SELECT * FROM invites WHERE id = ?', await sha256Hex(input.token));
  if (!invite) throw notFound('This invitation link is not valid. Ask the workspace admin for a new one.');

  if (invite.email.toLowerCase() !== user.email.toLowerCase()) {
    throw forbidden(
      `This invitation was sent to ${maskEmail(invite.email)}. Sign out, then sign in with that email address to accept it.`,
    );
  }

  const membership = await first<{ role: Role }>(
    db,
    'SELECT role FROM memberships WHERE org_id = ? AND user_id = ?',
    invite.org_id,
    user.id,
  );
  if (invite.accepted_at !== null) {
    // Already accepted (e.g. automatically at sign-in): idempotent for the invited person. Opening the invitation
    // and accepting it is an explicit acknowledgement, so the "you were added to …" notice is not needed any more.
    if (membership) {
      await run(db, 'UPDATE memberships SET join_notice = 0 WHERE org_id = ? AND user_id = ?', invite.org_id, user.id);
      return c.json({ orgId: invite.org_id } satisfies AcceptInviteResponse);
    }
    throw notFound('This invitation was already used. Ask the workspace admin for a new one.');
  }
  if (invite.expires_at <= now) {
    throw notFound('This invitation has expired. Ask the workspace admin for a new one.');
  }

  // The seat was reserved when the invite was sent, so accepting never exceeds the plan.
  // Existing members keep their current role.
  await batch(db, [
    stmt(
      db,
      `INSERT INTO memberships (org_id, user_id, role, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (org_id, user_id) DO NOTHING`,
      invite.org_id,
      user.id,
      invite.role,
      now,
    ),
    stmt(db, 'UPDATE invites SET accepted_at = ? WHERE id = ? AND accepted_at IS NULL', now, invite.id),
  ]);
  return c.json({ orgId: invite.org_id } satisfies AcceptInviteResponse);
});

// ───────────────────────── members ─────────────────────────

teamRoutes.patch('/members/:userId', requireOrg('admin'), async (c) => {
  const { user, org, role: actorRole } = getOrgContext(c);
  const targetId = userIdParam(c.req.param('userId'));
  const input = await readJson(c, UpdateMemberInputSchema);
  const db = c.env.DB;

  const target = await getMember(c.env, org.id, targetId);
  if (!target) throw notFound('That person is not in this workspace.');
  if (target.role === input.role) return c.json(toTeamMember(target));

  if (target.role === 'owner' && actorRole !== 'owner') {
    throw forbidden("Only an owner can change an owner's role.");
  }

  if (input.role === 'owner') {
    if (actorRole !== 'owner') throw forbidden('Only an owner can make someone an owner.');
    // Transfer: target becomes owner, the acting owner steps down to admin (atomic).
    await batch(db, [
      stmt(db, "UPDATE memberships SET role = 'owner' WHERE org_id = ? AND user_id = ?", org.id, targetId),
      stmt(db, "UPDATE memberships SET role = 'admin' WHERE org_id = ? AND user_id = ?", org.id, user.id),
    ]);
  } else {
    if (target.role === 'owner') {
      // Guarded in SQL as well so two concurrent demotions cannot leave the workspace without an owner.
      const res = await run(
        db,
        `UPDATE memberships SET role = ?1 WHERE org_id = ?2 AND user_id = ?3
           AND (SELECT COUNT(*) FROM memberships WHERE org_id = ?2 AND role = 'owner') > 1`,
        input.role,
        org.id,
        targetId,
      );
      if (changes(res) === 0) {
        throw conflict('A workspace needs at least one owner. Make someone else owner first.');
      }
    } else {
      await run(db, 'UPDATE memberships SET role = ? WHERE org_id = ? AND user_id = ?', input.role, org.id, targetId);
    }
  }

  const updated = await getMember(c.env, org.id, targetId);
  if (!updated) throw notFound('That person is not in this workspace.');
  return c.json(toTeamMember(updated));
});

/** In an expired workspace only leaving (removing yourself) keeps working; removing someone else is locked (402). */
const leavingOnly = (c: Context<AppEnv>, user: UserRow) => c.req.param('userId') === user.id;

teamRoutes.delete('/members/:userId', requireOrg('viewer', { allowExpired: leavingOnly }), async (c) => {
  const { user, org, role: actorRole } = getOrgContext(c);
  const targetId = userIdParam(c.req.param('userId'));
  const self = targetId === user.id;
  if (!self && !hasRole(actorRole, 'admin')) throw forbidden('Only admins and owners can remove people.');

  const target = await getMember(c.env, org.id, targetId);
  if (!target) throw notFound('That person is not in this workspace.');

  if (target.role === 'owner') {
    if (!self && actorRole !== 'owner') throw forbidden('Only an owner can remove an owner.');
    if ((await countOwners(c.env, org.id)) <= 1) {
      throw conflict(
        self
          ? "You are the only owner, so you can't leave. Make someone else owner first."
          : 'A workspace needs at least one owner.',
      );
    }
  }

  const res = await run(
    c.env.DB,
    `DELETE FROM memberships WHERE org_id = ?1 AND user_id = ?2
       AND (role <> 'owner' OR (SELECT COUNT(*) FROM memberships WHERE org_id = ?1 AND role = 'owner') > 1)`,
    org.id,
    targetId,
  );
  if (changes(res) === 0) throw new HttpError('conflict', 'A workspace needs at least one owner.');
  return c.json({ ok: true as const });
});
