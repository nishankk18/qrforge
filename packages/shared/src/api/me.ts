/**
 * Me / org / team endpoints (owner: W-AUTH).
 *
 * Me & org
 * - GET    /me                       → Me
 * - PATCH  /me       UpdateMeInput   → User
 * - GET    /me/deletion-preview      → DeletionPreview (what DELETE /me would do; nothing changes)
 * - DELETE /me                       → OkResponse. Workspaces where the user is the only owner: with other members,
 *                                      ownership moves to the longest-standing admin (else member); without, the
 *                                      workspace is deleted after its renewing Polar subscriptions are revoked
 *                                      (a failing Polar call → 502 and nothing is deleted).
 * - GET    /me/export                → JSON download (Content-Disposition attachment): the user, memberships and
 *                                      support tickets, plus — for every workspace where the user is OWNER or ADMIN —
 *                                      its codes (each with the keys of the uploaded files it uses), folders,
 *                                      templates, domains, feedback responses, daily scan totals, members, invites and
 *                                      subscriptions. No secrets, no visitor hashes, no files. Works after a plan ended.
 * - POST   /me/join-notices/dismiss  DismissJoinNoticeInput → OkResponse  (acknowledge Me.joinedNotices; no orgId = all)
 * - PATCH  /org      UpdateOrgInput  → OrgInfo   (name/brandDesign: admin+; onboarding: any member)
 *
 * Team (admin+ except GET)
 * - GET    /team                              → TeamResponse
 * - POST   /team/invites   CreateInviteInput  → CreateInviteResponse (emails APP_URL/app/invite?token=…)
 * - DELETE /team/invites/:id                  → OkResponse   (id = public_id)
 * - PATCH  /team/members/:userId  UpdateMemberInput → TeamMember
 *          (role 'owner' is only allowed for the current owner and transfers ownership; the old owner becomes admin)
 * - DELETE /team/members/:userId              → OkResponse   (members may remove themselves = leave)
 * - POST   /invites/accept  AcceptInviteInput → AcceptInviteResponse (logged in; email must match the invite)
 */
import * as z from 'zod';
import { DesignSchema } from '../design';
import { trimTrailingSlashes } from '../utils';
import { INVITABLE_ROLES, ROLES, type TeamInvite, type TeamMember } from './models';

/** One entry of EXPIRED_WORKSPACE_ALLOWED_API. `*` in `path` matches the rest of the path; `:self` = own user id. */
export interface AllowedApiCall {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | '*';
  path: string;
}

/**
 * The API calls that keep working while the active workspace's plan has ended (`Me.plan.plan === 'none'`). Every other
 * workspace endpoint answers 402 `{ error: { code: 'plan_expired', message: PLAN_EXPIRED_MESSAGE } }` — default-deny:
 * a new endpoint is locked unless the worker opts it in (`requireOrg(role, { allowExpired })`) and it is listed here.
 * Account routes (me, auth, support, accepting an invite) never depend on the workspace; `/api/admin/*` is staff-only
 * and never locked; `/api/webhooks/*` is public and signature-checked. The app's lock screen leaves Billing, Settings
 * (Profile, Privacy & data), Support, Invite and Admin usable.
 */
export const EXPIRED_WORKSPACE_ALLOWED_API: readonly AllowedApiCall[] = [
  { method: 'GET', path: '/api/me' },
  { method: 'PATCH', path: '/api/me' },
  { method: 'DELETE', path: '/api/me' },
  { method: 'GET', path: '/api/me/deletion-preview' },
  { method: 'GET', path: '/api/me/export' },
  { method: 'POST', path: '/api/me/join-notices/dismiss' },
  { method: '*', path: '/api/auth/*' },
  { method: 'GET', path: '/api/billing' },
  { method: 'POST', path: '/api/billing/checkout' },
  { method: 'POST', path: '/api/billing/portal' },
  { method: '*', path: '/api/support/*' },
  { method: 'GET', path: '/api/team' },
  // Leaving the workspace only; removing someone else stays locked.
  { method: 'DELETE', path: '/api/team/members/:self' },
  { method: 'POST', path: '/api/invites/accept' },
  { method: '*', path: '/api/admin/*' },
  { method: '*', path: '/api/webhooks/*' },
];

/**
 * Query parameter of a dashboard link that names the workspace it is about: `APP_URL/app/billing?org=<orgId>`,
 * `APP_URL/app/settings?tab=privacy&org=<orgId>`. Emails about one workspace (plan ended, deletion warnings, trial
 * reminder) always carry it. The app switches the active workspace to it when the signed-in user is a member (and
 * ignores it otherwise), then drops it from the URL.
 */
export const ORG_QUERY_PARAM = 'org';

/**
 * `${appUrl}/app${path}?<params>&org=<orgId>` — a dashboard link that opens `path` (e.g. '/billing', '/settings') in
 * workspace `orgId`. Extra params come first, `org` last.
 */
export function workspaceAppUrl(
  appUrl: string,
  path: string,
  orgId: string,
  params: Record<string, string> = {},
): string {
  const query = new URLSearchParams(params);
  query.set(ORG_QUERY_PARAM, orgId);
  return `${trimTrailingSlashes(appUrl)}/app${path.startsWith('/') ? path : `/${path}`}?${query.toString()}`;
}

/** Whether `method path` (a concrete path, e.g. `/api/team/members/u1`) keeps working in an expired workspace. */
export function isAllowedWhenExpired(method: string, path: string, selfUserId?: string | null): boolean {
  const m = method.toUpperCase();
  return EXPIRED_WORKSPACE_ALLOWED_API.some((a) => {
    if (a.method !== '*' && a.method !== m) return false;
    if (a.path.endsWith('/*')) return path === a.path.slice(0, -2) || path.startsWith(a.path.slice(0, -1));
    if (a.path.endsWith('/:self')) return !!selfUserId && path === `${a.path.slice(0, -':self'.length)}${selfUserId}`;
    return path === a.path;
  });
}

/** A workspace that DELETE /me would delete (the user is its only member). */
export interface DeletionPreviewDeleted {
  id: string;
  name: string;
  /** Codes that are not in the trash. */
  codes: number;
}

/** A workspace whose ownership DELETE /me would hand over. */
export interface DeletionPreviewTransferred {
  id: string;
  name: string;
  newOwnerEmail: string;
  /**
   * The workspace's plan has ended (its PlanInfo.plan is 'none'): it stays locked after the hand-over until someone
   * renews, and its data is deleted after `dataKeptUntil`. Always sent (typed optional so older fixtures compile).
   */
  planEnded?: boolean;
  /** Same as the workspace's PlanInfo.dataKeptUntil (last UTC day its data is kept, 00:00 UTC ms); null unless planEnded. */
  dataKeptUntil?: number | null;
  /**
   * Same as the workspace's PlanInfo.dataDeletionAt (when its retention period runs out; its UTC day is
   * dataKeptUntil); null unless planEnded. Show dataKeptUntil, not this.
   */
  dataDeletionAt?: number | null;
}

/** `GET /me/deletion-preview` */
export interface DeletionPreview {
  workspacesDeleted: DeletionPreviewDeleted[];
  workspacesTransferred: DeletionPreviewTransferred[];
  /** Renewing subscriptions (of deleted workspaces) that are revoked right away. */
  subscriptionsCancelled: number;
}

export const UpdateMeInputSchema = z.object({
  name: z.string().trim().min(1, 'Enter your name').max(80).optional(),
  marketingOptIn: z.boolean().optional(),
});
export type UpdateMeInput = z.input<typeof UpdateMeInputSchema>;

/** Acknowledges the "you were added to …" notice of one workspace (or of all when orgId is omitted). */
export const DismissJoinNoticeInputSchema = z.object({
  orgId: z.string().trim().min(1).max(64).optional(),
});
export type DismissJoinNoticeInput = z.input<typeof DismissJoinNoticeInputSchema>;

export const OnboardingFlagsSchema = z.object({
  createdCode: z.boolean().optional(),
  customizedDesign: z.boolean().optional(),
  downloaded: z.boolean().optional(),
  testedScan: z.boolean().optional(),
  invitedTeam: z.boolean().optional(),
  dismissed: z.boolean().optional(),
});

export const UpdateOrgInputSchema = z.object({
  name: z.string().trim().min(1, 'Enter a workspace name').max(80).optional(),
  /** null clears the brand kit. */
  brandDesign: DesignSchema.nullable().optional(),
  /** Merged into the stored flags (only provided keys change). */
  onboarding: OnboardingFlagsSchema.optional(),
});
export type UpdateOrgInput = z.input<typeof UpdateOrgInputSchema>;

export interface TeamResponse {
  members: TeamMember[];
  invites: TeamInvite[];
  /** used = members + pending invites; limit null = unlimited. */
  seats: { used: number; limit: number | null };
}

export const CreateInviteInputSchema = z.object({
  email: z.string().trim().toLowerCase().max(254).pipe(z.email('Enter a valid email address')),
  role: z.enum(INVITABLE_ROLES).default('editor'),
});
export type CreateInviteInput = z.input<typeof CreateInviteInputSchema>;

export interface CreateInviteResponse extends TeamInvite {
  /** Only when ENVIRONMENT=development: the invite link. */
  devLink?: string;
}

export const UpdateMemberInputSchema = z.object({ role: z.enum(ROLES) });
export type UpdateMemberInput = z.input<typeof UpdateMemberInputSchema>;

export const AcceptInviteInputSchema = z.object({ token: z.string().min(10).max(200) });
export type AcceptInviteInput = z.input<typeof AcceptInviteInputSchema>;

export interface AcceptInviteResponse {
  orgId: string;
}

export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
