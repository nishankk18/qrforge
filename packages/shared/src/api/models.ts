/**
 * Shared view models returned by the API (SPEC §7). Timestamps are ms since epoch.
 */
import type { Design } from '../design';
import type { PlanInfo } from '../plans';
import type { QrContentMap, QrMode, QrTypeId } from '../qr-types';
import type { PublicRules } from '../rules';
import type { Pixels, Utm } from '../tracking';

export type {
  PlanInfo,
  PlanLimits,
  PlanFeatures,
  PlanSubscriptionInfo,
  EffectivePlanId,
  PlanSource,
} from '../plans';

// ───────────────────────── roles ─────────────────────────

export const ROLES = ['owner', 'admin', 'editor', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

/** Roles that can be assigned through invites / role changes (ownership moves via transfer only). */
export const INVITABLE_ROLES = ['admin', 'editor', 'viewer'] as const;
export type InvitableRole = (typeof INVITABLE_ROLES)[number];

export const ROLE_RANK: Record<Role, number> = { viewer: 0, editor: 1, admin: 2, owner: 3 };

/** viewer = read-only; editor = codes/folders/templates; admin = + team, domains, billing; owner = + delete org, transfer. */
export function hasRole(role: Role | null | undefined, min: Role): boolean {
  return !!role && ROLE_RANK[role] >= ROLE_RANK[min];
}

export const ROLE_LABELS: Record<Role, string> = {
  owner: 'Owner',
  admin: 'Admin',
  editor: 'Editor',
  viewer: 'Viewer',
};

export const ROLE_DESCRIPTIONS: Record<Role, string> = {
  owner: 'Full access, including deleting the workspace.',
  admin: 'Manage codes, team, domains and billing.',
  editor: 'Create and edit codes, folders and templates.',
  viewer: 'View codes and analytics.',
};

// ───────────────────────── user & org ─────────────────────────

export interface User {
  id: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
  /** users.is_admin OR email listed in ADMIN_EMAILS. */
  isAdmin: boolean;
  marketingOptIn: boolean;
  createdAt: number;
}

export interface OrgSummary {
  id: string;
  name: string;
  role: Role;
}

/** Onboarding checklist flags stored in `orgs.onboarding`. */
export interface OnboardingFlags {
  createdCode?: boolean;
  customizedDesign?: boolean;
  downloaded?: boolean;
  testedScan?: boolean;
  invitedTeam?: boolean;
  /** User hid the checklist. */
  dismissed?: boolean;
}

export const ONBOARDING_KEYS = [
  'createdCode',
  'customizedDesign',
  'downloaded',
  'testedScan',
  'invitedTeam',
  'dismissed',
] as const satisfies readonly (keyof OnboardingFlags)[];

export interface OrgInfo {
  id: string;
  name: string;
  /** Brand kit: default design for new codes. */
  brandDesign: Design | null;
  onboarding: OnboardingFlags;
  createdAt: number;
}

/** Current usage counters (trashed codes excluded; seats include pending invites). */
export interface Usage {
  dynamicCodes: number;
  staticCodes: number;
  scansThisMonth: number;
  seats: number;
  domains: number;
  /** Bytes of uploaded files stored for the workspace (orgs.storage_bytes; limit: plan.limits.storageBytes). */
  storageBytes: number;
}

/**
 * A workspace the user was added to automatically at sign-in (a pending invite for their email, SPEC §7). The app
 * shows it once ("You were added to <orgName> by <invitedByEmail>" + Leave / OK) and then calls
 * `POST /api/me/join-notices/dismiss {orgId}`. Leaving = `DELETE /api/team/members/<own user id>` with X-Org-Id.
 */
export interface JoinedNotice {
  orgId: string;
  orgName: string;
  role: Role;
  /** Verified email of the inviter (null when that account no longer exists). */
  invitedByEmail: string | null;
  joinedAt: number;
}

/** `GET /api/me` */
export interface Me {
  user: User;
  org: OrgInfo;
  role: Role;
  orgs: OrgSummary[];
  plan: PlanInfo;
  usage: Usage;
  /** Workspaces joined automatically at sign-in that the user has not acknowledged yet (usually empty). */
  joinedNotices?: JoinedNotice[];
}

// ───────────────────────── codes ─────────────────────────

export const CODE_STATUSES = ['active', 'paused', 'blocked'] as const;
export type CodeStatus = (typeof CODE_STATUSES)[number];

export interface Code<T extends QrTypeId = QrTypeId> {
  id: string;
  name: string;
  type: T;
  mode: QrMode;
  /** Dynamic codes only. */
  slug: string | null;
  /** Full short link (custom domain or SHORT_URL); null for static codes. */
  shortUrl: string | null;
  /** The exact string encoded in the QR: shortUrl for dynamic, encodeStaticPayload() for static. */
  qrPayload: string;
  domainId: string | null;
  folderId: string | null;
  content: QrContentMap[T];
  design: Design;
  status: CodeStatus;
  /** Set when an admin blocked the code. */
  blockedReason: string | null;
  rules: PublicRules;
  utm: Utm | null;
  pixels: Pixels | null;
  tags: string[];
  scanCount: number;
  lastScanAt: number | null;
  createdAt: number;
  updatedAt: number;
  /** Non-null = in trash. */
  deletedAt: number | null;
}

/** List row: Code without content/rules/pixels, plus a human `destination` preview. */
export type CodeSummary = Omit<Code, 'content' | 'rules' | 'pixels'> & {
  destination: string;
  hasPassword: boolean;
};

export interface FeedbackEntry {
  id: string;
  rating: number;
  comment: string | null;
  email: string | null;
  createdAt: number;
}

// ───────────────────────── library ─────────────────────────

export interface Folder {
  id: string;
  name: string;
  /** Non-trashed codes in the folder. */
  codeCount: number;
  createdAt: number;
}

export interface DesignTemplate {
  id: string;
  name: string;
  design: Design;
  createdAt: number;
}

export const UPLOAD_PURPOSES = ['logo', 'pdf', 'image', 'audio', 'video', 'avatar', 'attachment'] as const;
export type UploadPurpose = (typeof UPLOAD_PURPOSES)[number];

export interface UploadResult {
  /** R2 key `o/<orgId>/<id>.<ext>` (use in content `*Key` fields / design.logo.key). */
  key: string;
  /** Public URL `${API_URL}/f/<key>`. */
  url: string;
  size: number;
  contentType: string;
}

// ───────────────────────── team ─────────────────────────

export interface TeamMember {
  userId: string;
  email: string;
  name: string | null;
  role: Role;
  createdAt: number;
}

export interface TeamInvite {
  /** invites.public_id (non-secret). */
  id: string;
  email: string;
  role: InvitableRole;
  expiresAt: number;
}

// ───────────────────────── domains ─────────────────────────

export const DOMAIN_STATUSES = ['pending', 'active', 'failed'] as const;
export type DomainStatus = (typeof DOMAIN_STATUSES)[number];

export interface DnsRecord {
  type: 'CNAME' | 'TXT' | 'A' | 'AAAA';
  name: string;
  value: string;
  /** What the record is for, e.g. "Routing" or "Certificate validation". */
  purpose?: string;
}

export interface Domain {
  id: string;
  hostname: string;
  status: DomainStatus;
  /**
   * DNS records the customer must add: the routing CNAME, the ownership TXT record
   * (`_qrforge-verify.<hostname>`, purpose "Ownership check") and any certificate records.
   */
  verification: DnsRecord[] | null;
  /**
   * The ownership TXT record was seen (required before the domain can become active; claims that stay unverified are
   * released after 7 days).
   */
  ownershipVerified?: boolean;
  createdAt: number;
  updatedAt: number;
}

// ───────────────────────── support ─────────────────────────

export const TICKET_TOPICS = ['scanning', 'design', 'billing', 'account', 'abuse', 'other'] as const;
export type TicketTopic = (typeof TICKET_TOPICS)[number];

export const TICKET_TOPIC_LABELS: Record<TicketTopic, string> = {
  scanning: 'A code does not scan or redirect',
  design: 'Designing & downloading',
  billing: 'Billing & plans',
  account: 'Account & team',
  abuse: 'Report abuse',
  other: 'Something else',
};

export const TICKET_STATUSES = ['open', 'pending', 'closed'] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];
export type TicketPriority = 'normal' | 'high';

export interface TicketSummary {
  id: string;
  topic: TicketTopic;
  status: TicketStatus;
  priority: TicketPriority;
  /** First ~160 chars of the message. */
  preview: string;
  createdAt: number;
  updatedAt: number;
}

export interface TicketMessage {
  id: string;
  author: 'customer' | 'staff';
  body: string;
  createdAt: number;
}

export interface TicketDetail extends TicketSummary {
  name: string;
  email: string;
  codeLink: string | null;
  message: string;
  attachmentUrl: string | null;
  messages: TicketMessage[];
}
