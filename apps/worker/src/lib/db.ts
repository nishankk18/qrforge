/**
 * Tiny typed D1 helpers + row types (mirroring migrations/0001_init.sql) + row → API model mappers.
 */
import {
  coerceDesign,
  destinationPreview,
  encodeStaticPayload,
  joinShortUrl,
  parseStoredRules,
  safeParseContent,
  toPublicRules,
  type Design,
  type QrMode,
  type QrTypeId,
} from '@qrforge/shared';
import type {
  Code,
  CodeStatus,
  CodeSummary,
  DesignTemplate,
  DnsRecord,
  Domain,
  DomainStatus,
  Folder,
  InvitableRole,
  OnboardingFlags,
  OrgInfo,
  Role,
  TeamInvite,
  TicketPriority,
  TicketStatus,
  TicketSummary,
  TicketTopic,
  User,
} from '@qrforge/shared/api';
import type { Pixels, Utm } from '@qrforge/shared/tracking';

// ───────────────────────── row types (snake_case, exactly as stored) ─────────────────────────

/** SQLite booleans are 0/1 integers. */
export type Bool = 0 | 1;

export interface UserRow {
  id: string;
  email: string;
  name: string | null;
  avatar_url: string | null;
  google_sub: string | null;
  is_admin: Bool;
  marketing_opt_in: Bool;
  created_at: number;
  last_login_at: number | null;
}

export interface SessionRow {
  /** SHA-256 hex of the raw cookie token. */
  id: string;
  user_id: string;
  expires_at: number;
  created_at: number;
  user_agent: string | null;
}

export interface AuthTokenRow {
  id: string;
  email: string;
  redirect: string | null;
  expires_at: number;
  used_at: number | null;
  created_at: number;
}

export interface OrgRow {
  id: string;
  name: string;
  trial_ends_at: number | null;
  /** 0 none, 1 "2 days left" sent (2 = the retired "trial ended" email; that job is done by expiry_notice now). */
  trial_reminder_sent: number;
  plan_override: string | null;
  polar_customer_id: string | null;
  /** Design JSON or null. */
  brand_design: string | null;
  /** JSON OnboardingFlags. */
  onboarding: string;
  created_at: number;
  /** Bytes of uploaded files (migration 0002). */
  storage_bytes: number;
  /**
   * When the workspace was first seen without an active plan (migration 0004; set by the daily cron, cleared when
   * access returns). The data is deleted DATA_RETENTION_AFTER_EXPIRY_DAYS later.
   */
  expired_at: number | null;
  /**
   * Expiry emails DELIVERED for the current expiry: 0 none · 1 "plan ended" · 2 "deleted in 30 days" · 3 "deleted in 7
   * days" (migration 0004; since 0005 only raised after a successful send).
   */
  expiry_notice: number;
  /** Last POST /api/billing/checkout or /portal (migration 0005): the wipe waits 24 h after it. */
  checkout_started_at: number | null;
  /** An expiry email is being sent since this time (migration 0005; stale after an hour). NULL = none in flight. */
  expiry_notice_claimed_at: number | null;
  /** When the final warning was delivered for the current expiry (migration 0005). The wipe needs it ≥ 1 day old. */
  final_notice_sent_at: number | null;
  /** Last UTC day (00:00 UTC ms) promised in a deletion email (migration 0005); never lowered. */
  data_kept_until: number | null;
  /** 1 = expired_at is the real end of the plan, 0 = an estimate, NULL = not recorded (migration 0005). */
  expired_at_exact: number | null;
}

export interface MembershipRow {
  org_id: string;
  user_id: string;
  role: Role;
  created_at: number;
  /** Inviter's user id when the membership came from an invite accepted at sign-in (migration 0003). */
  invited_by: string | null;
  /** 1 until the user acknowledged the "you were added to …" notice (migration 0003). */
  join_notice: number;
}

export interface InviteRow {
  /** SHA-256 hex of the raw invite token. */
  id: string;
  public_id: string;
  org_id: string;
  email: string;
  role: InvitableRole;
  invited_by: string | null;
  expires_at: number;
  accepted_at: number | null;
  created_at: number;
}

export interface SubscriptionRow {
  id: string;
  org_id: string;
  plan: 'starter' | 'advanced' | 'professional';
  interval: 'month' | 'year';
  status: string;
  current_period_end: number | null;
  cancel_at_period_end: Bool;
  polar_customer_id: string | null;
  polar_product_id: string | null;
  created_at: number;
  updated_at: number;
}

export interface WebhookEventRow {
  id: string;
  type: string;
  received_at: number;
}

export interface FolderRow {
  id: string;
  org_id: string;
  name: string;
  created_at: number;
}

export interface TemplateRow {
  id: string;
  org_id: string;
  name: string;
  design: string;
  created_at: number;
}

export interface DomainRow {
  id: string;
  org_id: string;
  hostname: string;
  cf_custom_hostname_id: string | null;
  status: DomainStatus;
  /** JSON DnsRecord[] */
  verification: string | null;
  /** Random token the customer publishes as TXT _qrforge-verify.<hostname> (migration 0003). */
  verify_token: string | null;
  /** When the ownership TXT record was first seen (null = never verified). */
  verified_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface CodeRow {
  id: string;
  org_id: string;
  folder_id: string | null;
  name: string;
  type: QrTypeId;
  mode: QrMode;
  slug: string | null;
  domain_id: string | null;
  /** JSON content. */
  content: string;
  /** JSON Design. */
  design: string;
  status: CodeStatus;
  /** JSON Rules (incl. passwordHash). */
  rules: string;
  /** JSON Utm or null. */
  utm: string | null;
  /** JSON Pixels or null. */
  pixels: string | null;
  /** JSON string[]. */
  tags: string;
  scan_count: number;
  last_scan_at: number | null;
  blocked_reason: string | null;
  created_by: string | null;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
}

export interface ScanRow {
  id: number;
  code_id: string;
  org_id: string;
  ts: number;
  country: string | null;
  region: string | null;
  city: string | null;
  device: string | null;
  os: string | null;
  browser: string | null;
  lang: string | null;
  visitor: string | null;
  is_unique: Bool;
  variant: string | null;
}

export interface UsageMonthlyRow {
  org_id: string;
  month: string;
  scans: number;
}

export interface FeedbackRow {
  id: string;
  code_id: string;
  org_id: string;
  rating: number;
  comment: string | null;
  email: string | null;
  created_at: number;
}

export interface TicketRow {
  id: string;
  org_id: string | null;
  user_id: string | null;
  name: string;
  email: string;
  topic: TicketTopic;
  code_link: string | null;
  message: string;
  status: TicketStatus;
  priority: TicketPriority;
  attachment_key: string | null;
  created_at: number;
  updated_at: number;
}

export interface TicketMessageRow {
  id: string;
  ticket_id: string;
  author: 'customer' | 'staff';
  body: string;
  created_at: number;
}

export interface ArticleVoteRow {
  id: number;
  slug: string;
  helpful: Bool;
  created_at: number;
}

export interface BlockedDomainRow {
  hostname: string;
  reason: string | null;
  created_at: number;
}

// ───────────────────────── query helpers ─────────────────────────

export type SqlValue = string | number | boolean | null | undefined | ArrayBuffer | Uint8Array;

/** D1 rejects `undefined` and wants 0/1 for booleans. */
function bindable(v: SqlValue): string | number | null | ArrayBuffer {
  if (v === undefined || v === null) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v instanceof Uint8Array) return v.slice().buffer as ArrayBuffer;
  return v;
}

/** Prepared statement with safe binding. */
export function stmt(db: D1Database, sql: string, ...params: SqlValue[]): D1PreparedStatement {
  const s = db.prepare(sql);
  return params.length ? s.bind(...params.map(bindable)) : s;
}

/** First row or null. */
export async function first<T>(db: D1Database, sql: string, ...params: SqlValue[]): Promise<T | null> {
  return (await stmt(db, sql, ...params).first<T>()) ?? null;
}

/** All rows. */
export async function all<T>(db: D1Database, sql: string, ...params: SqlValue[]): Promise<T[]> {
  const r = await stmt(db, sql, ...params).all<T>();
  return r.results ?? [];
}

/** Execute a write; returns D1 meta (changes, last_row_id, …). */
export async function run(db: D1Database, sql: string, ...params: SqlValue[]): Promise<D1Result> {
  return stmt(db, sql, ...params).run();
}

/** Atomic batch (D1 runs a batch in one implicit transaction). */
export async function batch(db: D1Database, statements: D1PreparedStatement[]): Promise<D1Result[]> {
  if (statements.length === 0) return [];
  return db.batch(statements);
}

/** Single number from `SELECT COUNT(*) AS n …`. */
export async function count(db: D1Database, sql: string, ...params: SqlValue[]): Promise<number> {
  const row = await first<{ n: number }>(db, sql, ...params);
  return row?.n ?? 0;
}

/** Number of rows changed by a write. */
export function changes(result: D1Result): number {
  return result.meta?.changes ?? 0;
}

/** JSON.parse with fallback (never throws). */
export function parseJson<T>(text: string | null | undefined, fallback: T): T {
  if (text === null || text === undefined || text === '') return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

/** JSON.stringify that maps undefined → null (for nullable JSON columns). */
export function toJson(value: unknown): string | null {
  return value === undefined || value === null ? null : JSON.stringify(value);
}

/** Escapes % and _ for `LIKE ? ESCAPE '\'`. */
export function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
}

// ───────────────────────── mappers ─────────────────────────

/** `isAdmin` = users.is_admin OR email ∈ ADMIN_EMAILS (pass the env list). */
export function toUser(row: UserRow, adminEmails?: string | null): User {
  const listed = (adminEmails ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    avatarUrl: row.avatar_url,
    isAdmin: row.is_admin === 1 || listed.includes(row.email.toLowerCase()),
    marketingOptIn: row.marketing_opt_in === 1,
    createdAt: row.created_at,
  };
}

export function toOrgInfo(row: OrgRow): OrgInfo {
  return {
    id: row.id,
    name: row.name,
    brandDesign: row.brand_design ? coerceDesign(row.brand_design) : null,
    onboarding: parseJson<OnboardingFlags>(row.onboarding, {}),
    createdAt: row.created_at,
  };
}

export function toFolder(row: FolderRow & { code_count?: number | null }): Folder {
  return { id: row.id, name: row.name, codeCount: row.code_count ?? 0, createdAt: row.created_at };
}

export function toTemplate(row: TemplateRow): DesignTemplate {
  return { id: row.id, name: row.name, design: coerceDesign(row.design), createdAt: row.created_at };
}

export function toDomain(row: DomainRow): Domain {
  return {
    id: row.id,
    hostname: row.hostname,
    status: row.status,
    verification: parseJson<DnsRecord[] | null>(row.verification, null),
    ownershipVerified: row.verified_at !== null && row.verified_at !== undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function toInvite(row: InviteRow): TeamInvite {
  return { id: row.public_id, email: row.email, role: row.role, expiresAt: row.expires_at };
}

export function toTicketSummary(row: TicketRow): TicketSummary {
  return {
    id: row.id,
    topic: row.topic,
    status: row.status,
    priority: row.priority,
    preview: row.message.length > 160 ? `${row.message.slice(0, 159)}…` : row.message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface ShortUrlContext {
  /** env.SHORT_URL */
  shortBase: string;
  /** Hostname of the code's custom domain (only when domain_id is set and the domain is known). */
  domainHostname?: string | null;
}

/** Short URL of a dynamic code (custom domain wins), null for static codes. */
export function shortUrlFor(row: Pick<CodeRow, 'mode' | 'slug'>, ctx: ShortUrlContext): string | null {
  if (row.mode !== 'dynamic' || !row.slug) return null;
  const base = ctx.domainHostname ? `https://${ctx.domainHostname}` : ctx.shortBase;
  return joinShortUrl(base, row.slug);
}

/** The exact string encoded in the QR image. */
export function qrPayloadFor(
  row: Pick<CodeRow, 'mode' | 'slug' | 'type' | 'content'>,
  ctx: ShortUrlContext,
): string {
  if (row.mode === 'dynamic') return shortUrlFor(row, ctx) ?? '';
  const parsed = safeParseContent(row.type, parseJson<unknown>(row.content, {}));
  if (!parsed.success) return '';
  try {
    return encodeStaticPayload(row.type, parsed.data);
  } catch {
    return '';
  }
}

/** Full Code model (content, public rules, tracking). */
export function toCode(row: CodeRow, ctx: ShortUrlContext): Code {
  const design: Design = coerceDesign(row.design);
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    mode: row.mode,
    slug: row.slug,
    shortUrl: shortUrlFor(row, ctx),
    qrPayload: qrPayloadFor(row, ctx),
    domainId: row.domain_id,
    folderId: row.folder_id,
    content: parseJson<Code['content']>(row.content, {} as Code['content']),
    design,
    status: row.status,
    blockedReason: row.blocked_reason,
    rules: toPublicRules(parseStoredRules(row.rules)),
    utm: parseJson<Utm | null>(row.utm, null),
    pixels: parseJson<Pixels | null>(row.pixels, null),
    tags: parseJson<string[]>(row.tags, []),
    scanCount: row.scan_count,
    lastScanAt: row.last_scan_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  };
}

/** List-row model (no content/rules/pixels; adds destination preview). */
export function toCodeSummary(row: CodeRow, ctx: ShortUrlContext): CodeSummary {
  const content = parseJson<unknown>(row.content, {});
  const rules = parseStoredRules(row.rules);
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    mode: row.mode,
    slug: row.slug,
    shortUrl: shortUrlFor(row, ctx),
    qrPayload: qrPayloadFor(row, ctx),
    domainId: row.domain_id,
    folderId: row.folder_id,
    design: coerceDesign(row.design),
    status: row.status,
    blockedReason: row.blocked_reason,
    utm: parseJson<Utm | null>(row.utm, null),
    tags: parseJson<string[]>(row.tags, []),
    scanCount: row.scan_count,
    lastScanAt: row.last_scan_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
    destination: destinationPreview(row.type, content),
    hasPassword: !!rules.passwordHash,
  };
}
