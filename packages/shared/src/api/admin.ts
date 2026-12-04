/**
 * Staff admin (owner: W-OPS). Only for users with is_admin=1 or an email listed in ADMIN_EMAILS.
 *
 * - GET    /admin/stats?fresh                   → AdminStats (cached ~10 min per edge location; fresh=1 recomputes)
 * - GET    /admin/orgs?q&page&pageSize          → ListResponse<AdminOrgSummary>
 * - GET    /admin/orgs/:id                      → AdminOrgDetail
 * - PATCH  /admin/orgs/:id   AdminUpdateOrgInput → AdminOrgDetail   (access given back → the recorded expiry and its
 *                                                   emails are reset; access taken away → the expiry is recorded as now)
 * - GET    /admin/codes?q&page&pageSize         → ListResponse<AdminCodeSummary>   (q: slug, name or destination)
 * - POST   /admin/codes/:id/block   BlockCodeInput → AdminCodeSummary
 * - POST   /admin/codes/:id/unblock             → AdminCodeSummary
 * - GET    /admin/tickets?status&page&pageSize  → ListResponse<AdminTicketSummary>
 * - GET    /admin/tickets/:id                   → AdminTicketDetail
 * - POST   /admin/tickets/:id/reply  TicketReplyInput → TicketDetail   (emails the customer; status → pending)
 * - PATCH  /admin/tickets/:id  UpdateTicketInput → TicketDetail
 * - GET    /admin/blocked-domains               → ListResponse<BlockedDomain>
 * - POST   /admin/blocked-domains  AddBlockedDomainInput → AddBlockedDomainResponse
 *          (also blocks every live dynamic code whose destinations use that host or a subdomain of it)
 * - DELETE /admin/blocked-domains?hostname=     → OkResponse
 * - POST   /admin/files/quarantine  AdminFileInput → AdminFileResponse  (takes one uploaded file offline: moved to a
 *                                                   non-public prefix, edge caches purged; blocking a code does this
 *                                                   automatically for the files only that code uses)
 * - POST   /admin/files/restore     AdminFileInput → AdminFileResponse  (puts it back online)
 */
import * as z from 'zod';
import {
  PLAN_IDS,
  type EffectivePlanId,
  type PlanId,
  type PlanSource,
  type PlanSubscriptionInfo,
} from '../plans';
import type { QrMode, QrTypeId } from '../qr-types';
import { PaginationQuerySchema, queryString, type ListResponse } from './common';
import {
  TICKET_STATUSES,
  type CodeStatus,
  type Role,
  type TicketDetail,
  type TicketSummary,
  type Usage,
} from './models';

export interface AdminStats {
  users: number;
  orgs: number;
  /** Orgs with a granting subscription, by plan. */
  payingOrgs: Record<PlanId, number>;
  trialingOrgs: number;
  /** Monthly recurring revenue estimate in USD cents (yearly subs / 12). */
  mrrCents: number;
  codes: { total: number; dynamic: number; static: number };
  scans30d: number;
  openTickets: number;
  /** When these numbers were computed (ms). The API caches them for a few minutes; `?fresh=1` recomputes. */
  generatedAt?: number;
  /** Workspaces whose plan has ended (effective plan 'none': locked, codes show the expired page). Always sent. */
  expiredOrgs?: number;
  /**
   * Expired workspaces whose data the daily cron deletes within the next 30 days (overdue ones included: expired more
   * than DATA_RETENTION_AFTER_EXPIRY_DAYS - 30 days ago, still without a plan, no override). Always sent.
   */
  deletionsDue30d?: number;
}

export const AdminListQuerySchema = PaginationQuerySchema.extend({ q: queryString(200) });
export type AdminListQuery = z.input<typeof AdminListQuerySchema>;

export interface AdminOrgSummary {
  id: string;
  name: string;
  ownerEmail: string | null;
  plan: EffectivePlanId;
  planSource: PlanSource;
  planOverride: PlanId | null;
  trialEndsAt: number | null;
  members: number;
  codes: number;
  createdAt: number;
  /** Only when `plan` is 'none': when the plan ended (ms; recorded by the cron, else estimated). Always sent. */
  expiredAt?: number | null;
  /** PlanInfo.expiredAtExact: expiredAt is the real end (false: estimated / backdated). Always sent. */
  expiredAtExact?: boolean;
  /** Only when `plan` is 'none': PlanInfo.dataKeptUntil, the last UTC day the data is kept (00:00 UTC ms). Always sent. */
  dataKeptUntil?: number | null;
  /**
   * Only when `plan` is 'none': PlanInfo.dataDeletionAt, when the retention period runs out (its UTC day =
   * dataKeptUntil is kept in full; the cron deletes from the next UTC day on, once the final warning was delivered a
   * day before). Always sent.
   */
  dataDeletionAt?: number | null;
}

export interface AdminOrgDetail extends AdminOrgSummary {
  usage: Usage;
  subscription: PlanSubscriptionInfo | null;
  polarCustomerId: string | null;
  memberList: { userId: string; email: string; name: string | null; role: Role; createdAt: number }[];
  recentCodes: AdminCodeSummary[];
}

export const AdminUpdateOrgInputSchema = z.object({
  /** null removes the override. */
  planOverride: z.enum(PLAN_IDS).nullable().optional(),
  /** ms epoch; null clears the trial. */
  trialEndsAt: z.number().int().nullable().optional(),
});
export type AdminUpdateOrgInput = z.input<typeof AdminUpdateOrgInputSchema>;

export interface AdminCodeSummary {
  id: string;
  orgId: string;
  orgName: string;
  name: string;
  type: QrTypeId;
  mode: QrMode;
  slug: string | null;
  shortUrl: string | null;
  destination: string;
  status: CodeStatus;
  blockedReason: string | null;
  scanCount: number;
  createdAt: number;
  deletedAt: number | null;
}

export const BlockCodeInputSchema = z.object({
  reason: z.string().trim().min(3, 'Give a reason').max(300),
});
export type BlockCodeInput = z.input<typeof BlockCodeInputSchema>;

export const AdminTicketsQuerySchema = PaginationQuerySchema.extend({
  status: z.enum(TICKET_STATUSES).optional(),
});
export type AdminTicketsQuery = z.input<typeof AdminTicketsQuerySchema>;

export interface AdminTicketSummary extends TicketSummary {
  name: string;
  email: string;
  orgId: string | null;
  /** Account that sent the ticket while signed in (null = anonymous contact form). */
  userId?: string | null;
  /**
   * true = `email` is the verified email of the signed-in account that sent the ticket; false = typed into the public
   * form by someone who was not signed in (unverified: never disclose account details based on it).
   */
  emailVerified?: boolean;
}

/** `GET /admin/tickets/:id` (and the reply / status responses): the thread plus who sent it. */
export interface AdminTicketDetail extends TicketDetail {
  orgId: string | null;
  userId: string | null;
  /** Same meaning as AdminTicketSummary.emailVerified. */
  emailVerified: boolean;
}

export const TicketReplyInputSchema = z.object({
  message: z.string().trim().min(1, 'Write a reply').max(10_000),
});
export type TicketReplyInput = z.input<typeof TicketReplyInputSchema>;

export const UpdateTicketInputSchema = z.object({ status: z.enum(TICKET_STATUSES) });
export type UpdateTicketInput = z.input<typeof UpdateTicketInputSchema>;

export interface BlockedDomain {
  hostname: string;
  reason: string | null;
  createdAt: number;
}

export const AddBlockedDomainInputSchema = z.object({
  hostname: z
    .string()
    .trim()
    .toLowerCase()
    .transform((v) => v.replace(/^[a-z]+:\/\//, '').replace(/[/?#].*$/, ''))
    .refine((v) => /^[a-z0-9.-]+\.[a-z]{2,63}$/.test(v), 'Enter a hostname like bad.example'),
  reason: z.string().trim().max(300).optional(),
});
export type AddBlockedDomainInput = z.input<typeof AddBlockedDomainInputSchema>;

export interface AddBlockedDomainResponse extends BlockedDomain {
  /** Live dynamic codes that pointed at the host and were blocked now ("Blocked domain: <host>"). */
  blockedCodes: number;
}

export const DeleteBlockedDomainQuerySchema = z.object({ hostname: z.string().trim().toLowerCase().min(1) });

/** An uploaded file: its key `o/<orgId>/<id>.<ext>` or its public URL (…/f/o/<orgId>/<id>.<ext>). */
export const AdminFileInputSchema = z.object({
  key: z
    .string()
    .trim()
    .max(600)
    .transform((v) => {
      const m = /(?:^|\/f\/|\/)(o\/[A-Za-z0-9_-]{1,64}\/[A-Za-z0-9_-]{1,64}\.[a-z0-9]{2,5})(?:[?#].*)?$/.exec(v);
      return m ? m[1] : v;
    })
    .refine((v) => /^o\/[A-Za-z0-9_-]{1,64}\/[A-Za-z0-9_-]{1,64}\.[a-z0-9]{2,5}$/.test(v), 'Paste a file link or key'),
});
export type AdminFileInput = z.input<typeof AdminFileInputSchema>;

export interface AdminFileResponse {
  key: string;
  /** false when there was nothing to move (already quarantined / restored, or no such file). */
  moved: boolean;
}

export type AdminOrgsResponse = ListResponse<AdminOrgSummary>;
export type AdminCodesResponse = ListResponse<AdminCodeSummary>;
export type AdminTicketsResponse = ListResponse<AdminTicketSummary>;
export type BlockedDomainsResponse = ListResponse<BlockedDomain>;
