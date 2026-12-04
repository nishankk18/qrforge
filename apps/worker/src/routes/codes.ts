/**
 * QR code endpoints (owner: W-CODES), mounted at `/api/codes`. Contract: packages/shared/src/api/codes.ts.
 *
 *   GET    /                 list (filters, search, sort, pagination, trash view)      viewer+
 *   POST   /                 create                                                   editor+
 *   POST   /bulk             bulk create with per-row errors                          editor+
 *   POST   /batch            pause/activate/move/trash/restore up to 200 codes        editor+
 *   GET    /:id              one code                                                 viewer+
 *   PATCH  /:id              update (type & mode immutable)                           editor+
 *   POST   /:id/duplicate    copy with a new slug                                     editor+
 *   DELETE /:id              move to trash · ?permanent=1 deletes a trashed code      editor+
 *   POST   /:id/restore      back from the trash (limit checked)                      editor+
 *   GET    /:id/feedback     feedback entries + average rating                        viewer+
 *
 * Every route is locked (402 plan_expired) while the workspace's plan has ended (lib/context.ts requireOrg).
 * Static link codes (url, email, sms, phone, location, whatsapp) can't be created any more — create, bulk and duplicate
 * answer 400 validation (`fields.mode`); existing ones still list, open, edit, trash and restore.
 *
 * Security: every query is scoped by the active membership's org_id (another org's code → 404); inputs are validated
 * with the shared zod schemas; the password hash never leaves the worker (toCode → toPublicRules); every destination
 * URL (content, link lists, social profiles, buttons, rule URLs) goes through lib/safety; file keys in content and
 * designs must live under the org's own `o/<orgId>/` prefix. Every mutation of a dynamic code drops its edge-cache
 * entry (scan/cache.ts).
 */
import {
  CODE_NAME_MAX,
  CreateCodeInputSchema,
  DeleteCodeQuerySchema,
  DuplicateCodeInputSchema,
  FeedbackQuerySchema,
  ListCodesQuerySchema,
  UpdateCodeInputSchema,
  BatchCodesInputSchema,
  BulkCreateInputSchema,
  canUse,
  featuresRequiredByRules,
  fileKeysOf,
  hasPixels,
  hasUtm,
  idParam,
  isQrTypeId,
  issuesToFields,
  mergeRules,
  modeProblem,
  pageToLimitOffset,
  parseStoredRules,
  parseContent,
  truncate,
  type BatchCodeError,
  type BatchCodesResponse,
  type BulkCreateResponse,
  type BulkRowError,
  type Code,
  type CodeSort,
  type CodeStatus,
  type CreateCodeData,
  type Design,
  type DomainStatus,
  type FeedbackEntry,
  type FeedbackListResponse,
  type ListCodesResponse,
  type PlanInfo,
  type QrTypeId,
  type Rules,
  type RulesInput,
} from '@qrforge/shared';
import type { Pixels, Utm } from '@qrforge/shared/tracking';
import { Hono, type Context } from 'hono';
import * as z from 'zod';
import type { AppEnv, Env } from '../env';
import { assertNotExpired, getOrgContext, requireOrg } from '../lib/context';
import { pbkdf2Hash } from '../lib/crypto';
import {
  batch,
  changes,
  first,
  likePattern,
  parseJson,
  run,
  stmt,
  toCode,
  toCodeSummary,
  type CodeRow,
  type FeedbackRow,
  type SqlValue,
} from '../lib/db';
import {
  HttpError,
  badRequest,
  conflict,
  forbidden,
  json,
  notFound,
  ok,
  parseOrThrow,
  readJson,
  readQuery,
} from '../lib/http';
import { newId } from '../lib/ids';
import {
  assertBulkRows,
  assertCanCreateCodeMix,
  assertCanCreateCodes,
  assertCodeFeatures,
  codeLimitError,
  codeLimitGuard,
} from '../lib/limits';
import { assertSafeUrls, findUnsafeUrls } from '../lib/safety';
import {
  customSlugProblem,
  findTakenSlugs,
  generateUniqueSlug,
  generateUniqueSlugs,
  isSlugAvailable,
  isSlugConflictError,
} from '../lib/slug';
import { collectDestinationUrls, type UrlRef } from '../lib/destinations';
import { retireSlugsStatement } from '../lib/orgs';
import { deleteUnreferencedFiles } from '../lib/storage';
import { invalidateCodeCache, invalidateCodesCache } from '../scan/cache';

export const codesRoutes = new Hono<AppEnv>();

// ───────────────────────── rows & mapping ─────────────────────────

/** A code row plus the hostname of its custom domain (LEFT JOIN), needed for `shortUrl`. */
export type CodeRowWithDomain = CodeRow & { domain_hostname: string | null };

const CODE_SELECT = `SELECT c.*, d.hostname AS domain_hostname
  FROM qr_codes c LEFT JOIN domains d ON d.id = c.domain_id AND d.org_id = c.org_id`;

function toApiCode(env: Env, row: CodeRowWithDomain): Code {
  return toCode(row, { shortBase: env.SHORT_URL, domainHostname: row.domain_hostname });
}

/** Loads a code of the org (trashed included) or throws 404. Never reveals codes of other orgs. */
async function loadCode(db: D1Database, orgId: string, id: string): Promise<CodeRowWithDomain> {
  const row = await first<CodeRowWithDomain>(db, `${CODE_SELECT} WHERE c.id = ? AND c.org_id = ?`, id, orgId);
  if (!row) throw notFound('This code does not exist or was deleted.');
  return row;
}

function codeId(c: Context<AppEnv>): string {
  const r = idParam.safeParse(c.req.param('id'));
  if (!r.success) throw notFound('This code does not exist or was deleted.');
  return r.data;
}

/** Drops the scan-path cache entry of a dynamic code (best effort; never fails the request). */
async function invalidate(
  env: Env,
  code: { mode: string; slug: string | null; domain_hostname?: string | null },
) {
  if (code.mode !== 'dynamic' || !code.slug) return;
  try {
    await invalidateCodeCache(env, { slug: code.slug, domainHostname: code.domain_hostname ?? null });
  } catch (err) {
    console.warn('[codes] cache invalidation failed', err);
  }
}

// ───────────────────────── validation helpers ─────────────────────────

/** Validates content against the code's (stored) type → 400 with `content.*` field paths. */
function parseContentOrThrow(type: QrTypeId, content: unknown): unknown {
  return parseContent(type, content);
}

/** Stable JSON (sorted keys) to compare stored values with incoming ones. */
function stableJson(value: unknown): string {
  return JSON.stringify(value ?? null, (_k, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)),
        )
      : v,
  );
}

/** True when the rules input sets anything at all (password, expiry, scan limit or any redirect rule). */
function rulesAreSet(rules: RulesInput | Rules | null | undefined): boolean {
  return !!rules && featuresRequiredByRules(rules).length > 0;
}

function usesSmartRedirects(rules: RulesInput | Rules | null | undefined): boolean {
  return !!rules && featuresRequiredByRules(rules).includes('smartRedirects');
}

/**
 * The part of `input` that differs from the stored rules (a new password always counts). Lets a client resend
 * unchanged rules after a downgrade without tripping the feature gate, while any new/changed rule is checked.
 */
function changedRules(current: Rules, input: RulesInput): RulesInput {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (key === 'password') {
      if (typeof value === 'string') out.password = value;
      continue;
    }
    if (stableJson(value) !== stableJson((current as Record<string, unknown>)[key])) out[key] = value;
  }
  return out as RulesInput;
}

/** Settings that only exist on dynamic codes. Empty values are accepted (and ignored) for static codes. */
function assertStaticHasNoDynamicSettings(input: {
  rules?: RulesInput | null;
  utm?: Utm | null;
  pixels?: Pixels | null;
  slug?: string | null;
  domainId?: string | null;
}): void {
  const fields: Record<string, string> = {};
  if (rulesAreSet(input.rules)) fields.rules = 'Rules only work on dynamic codes.';
  if (hasUtm(input.utm)) fields.utm = 'UTM parameters only work on dynamic codes.';
  if (hasPixels(input.pixels)) fields.pixels = 'Tracking pixels only work on dynamic codes.';
  if (input.slug) fields.slug = 'Only dynamic codes have a short link.';
  if (input.domainId) fields.domainId = 'Only dynamic codes can use a custom domain.';
  const keys = Object.keys(fields);
  if (keys.length) throw badRequest(fields[keys[0]], fields);
}

function assertRedirectRulesAllowed(type: QrTypeId, rules: RulesInput | Rules | null | undefined): void {
  if (type !== 'url' && usesSmartRedirects(rules)) {
    const message = 'Smart redirects only work on Website URL codes.';
    throw badRequest(message, { rules: message });
  }
}

/** Designs saved with a code/template must reference the org's own uploads and never a browser-only blob: URL. */
export function assertStorableDesign(orgId: string, design: Design | null | undefined): void {
  const logo = design?.logo;
  if (!logo) return;
  if (logo.url && /^blob:/i.test(logo.url)) {
    const message = 'Upload the logo before saving.';
    throw badRequest(message, { 'design.logo.url': message });
  }
  if (logo.key && !logo.key.startsWith(`o/${orgId}/`)) {
    const message = 'This logo belongs to another workspace. Upload it again.';
    throw badRequest(message, { 'design.logo.key': message });
  }
}

/** Every uploaded file referenced by the content must belong to this org (`o/<orgId>/…`). */
function assertOwnFiles(orgId: string, type: QrTypeId, content: unknown): void {
  const foreign = fileKeysOf(type, content).find((k) => !k.startsWith(`o/${orgId}/`));
  if (foreign) {
    const message = 'This file belongs to another workspace. Upload it again.';
    throw badRequest(message, { content: message });
  }
}

// Moved to lib/destinations (the scan path needs it too); re-exported for existing importers.
export { collectDestinationUrls };

async function assertCodeUrlsSafe(env: Env, type: QrTypeId, refs: UrlRef[]): Promise<void> {
  if (refs.length === 0) return;
  const fieldByUrl = new Map<string, string>();
  for (const r of refs) if (!fieldByUrl.has(r.url)) fieldByUrl.set(r.url, r.field);
  // Only link-list buttons may be mailto:/tel:; every other field is validated as http(s) by the content schema.
  await assertSafeUrls(
    env,
    refs.map((r) => r.url),
    { allowContactLinks: type === 'links', fieldOf: (u) => fieldByUrl.get(u) },
  );
}

// ───────────────────────── org references (folders, domains) ─────────────────────────

interface OrgRefs {
  folders: Set<string>;
  domains: Map<string, { hostname: string; status: DomainStatus }>;
}

async function loadOrgRefs(db: D1Database, orgId: string): Promise<OrgRefs> {
  const [folders, domains] = await batch(db, [
    stmt(db, 'SELECT id FROM folders WHERE org_id = ?', orgId),
    stmt(db, 'SELECT id, hostname, status FROM domains WHERE org_id = ?', orgId),
  ]);
  return {
    folders: new Set((folders.results as { id: string }[]).map((r) => r.id)),
    domains: new Map(
      (domains.results as { id: string; hostname: string; status: DomainStatus }[]).map((d) => [
        d.id,
        { hostname: d.hostname, status: d.status },
      ]),
    ),
  };
}

function assertFolder(refs: OrgRefs, folderId: string): void {
  if (!refs.folders.has(folderId)) {
    const message = 'This folder does not exist. Pick another one.';
    throw badRequest(message, { folderId: message });
  }
}

/** Custom domain of the org that is connected; returns its hostname. */
function activeDomainHostname(refs: OrgRefs, domainId: string): string {
  const d = refs.domains.get(domainId);
  if (!d) {
    const message = 'This domain does not exist in your workspace.';
    throw badRequest(message, { domainId: message });
  }
  if (d.status !== 'active') {
    const message = `${d.hostname} is not connected yet. Finish the DNS setup first.`;
    throw badRequest(message, { domainId: message });
  }
  return d.hostname;
}

// ───────────────────────── insert ─────────────────────────

const INSERT_COLUMNS = [
  'id',
  'org_id',
  'folder_id',
  'name',
  'type',
  'mode',
  'slug',
  'domain_id',
  'content',
  'design',
  'status',
  'rules',
  'utm',
  'pixels',
  'tags',
  'created_by',
  'created_at',
  'updated_at',
] as const;

/** `INSERT … SELECT … WHERE <plan-limit guard>`: changes() = 0 means the org hit its limit. */
function insertCodeStmt(db: D1Database, row: CodeRow, plan: PlanInfo): D1PreparedStatement {
  const guard = codeLimitGuard(row.org_id, plan, row.mode);
  const values: SqlValue[] = INSERT_COLUMNS.map((col) => row[col]);
  return stmt(
    db,
    `INSERT INTO qr_codes (${INSERT_COLUMNS.join(', ')})
     SELECT ${INSERT_COLUMNS.map(() => '?').join(', ')} WHERE ${guard.sql}`,
    ...values,
    ...guard.params,
  );
}

/** A validated create request turned into a row (slug and password hash are filled in afterwards). */
interface PreparedCode {
  row: CodeRowWithDomain;
  /** Custom slug to verify (dynamic only). */
  customSlug: string | null;
  /** Plain password to hash into rules.passwordHash (never stored as such). */
  password: string | null;
  rulesInput: RulesInput | null;
  urls: UrlRef[];
}

/**
 * Synchronous checks of one create request (plan state, features, dynamic-only settings, folder/domain ownership,
 * custom slug format, file ownership). Throws HttpError. Slug availability, password hashing and URL safety are
 * async and done by the caller (batched for bulk).
 */
function prepareNewCode(
  input: CreateCodeData,
  ctx: { orgId: string; userId: string; plan: PlanInfo; refs: OrgRefs; now: number },
): PreparedCode {
  const { orgId, plan, refs, now } = ctx;
  assertNotExpired(plan);
  const dynamic = input.mode === 'dynamic';

  if (!dynamic) assertStaticHasNoDynamicSettings(input);
  else {
    assertRedirectRulesAllowed(input.type, input.rules);
    assertCodeFeatures(plan, {
      rules: input.rules,
      utm: input.utm,
      pixels: input.pixels,
      slug: input.slug,
      domainId: input.domainId,
    });
  }

  if (input.folderId) assertFolder(refs, input.folderId);
  const domainHostname = dynamic && input.domainId ? activeDomainHostname(refs, input.domainId) : null;

  let customSlug: string | null = null;
  if (dynamic && input.slug) {
    const problem = customSlugProblem(input.slug);
    if (problem) throw badRequest(problem, { slug: problem });
    customSlug = input.slug;
  }

  assertStorableDesign(orgId, input.design);
  assertOwnFiles(orgId, input.type, input.content);

  const rulesInput = dynamic && input.rules ? input.rules : null;
  const password = rulesInput && typeof rulesInput.password === 'string' ? rulesInput.password : null;
  const utm = dynamic && hasUtm(input.utm) ? input.utm : null;
  const pixels = dynamic && hasPixels(input.pixels) ? input.pixels : null;

  const row: CodeRowWithDomain = {
    id: newId(),
    org_id: orgId,
    folder_id: input.folderId || null,
    name: input.name,
    type: input.type,
    mode: input.mode,
    slug: null,
    domain_id: domainHostname ? (input.domainId ?? null) : null,
    content: JSON.stringify(input.content),
    design: JSON.stringify(input.design),
    status: (input.status ?? 'active') as CodeStatus,
    rules: JSON.stringify(rulesInput ? mergeRules({}, rulesInput) : {}),
    utm: utm ? JSON.stringify(utm) : null,
    pixels: pixels ? JSON.stringify(pixels) : null,
    tags: JSON.stringify(input.tags ?? []),
    scan_count: 0,
    last_scan_at: null,
    blocked_reason: null,
    created_by: ctx.userId,
    created_at: now,
    updated_at: now,
    deleted_at: null,
    domain_hostname: domainHostname,
  };
  return {
    row,
    customSlug,
    password,
    rulesInput,
    urls: collectDestinationUrls(input.type, input.content, rulesInput),
  };
}

/** Stores the password hash (computed with PBKDF2 here, never returned) into the prepared row. */
function applyPasswordHash(p: PreparedCode, hash: string | null): void {
  if (!p.rulesInput) return;
  p.row.rules = JSON.stringify(mergeRules({}, p.rulesInput, hash));
}

// ───────────────────────── list ─────────────────────────

const ORDER_BY: Record<CodeSort, string> = {
  updated: 'c.updated_at DESC, c.id DESC',
  created: 'c.created_at DESC, c.id DESC',
  name: 'c.name COLLATE NOCASE ASC, c.id ASC',
  scans: 'c.scan_count DESC, c.updated_at DESC, c.id DESC',
};

codesRoutes.get('/', requireOrg(), async (c) => {
  const { org } = getOrgContext(c);
  const q = readQuery(c, ListCodesQuerySchema);
  const where: string[] = [
    'c.org_id = ?',
    q.trash === '1' ? 'c.deleted_at IS NOT NULL' : 'c.deleted_at IS NULL',
  ];
  const params: SqlValue[] = [org.id];

  if (q.folderId === 'none') where.push('c.folder_id IS NULL');
  else if (q.folderId) {
    where.push('c.folder_id = ?');
    params.push(q.folderId);
  }
  if (q.type) {
    where.push('c.type = ?');
    params.push(q.type);
  }
  if (q.mode) {
    where.push('c.mode = ?');
    params.push(q.mode);
  }
  if (q.status) {
    where.push('c.status = ?');
    params.push(q.status);
  }
  if (q.tag) {
    // CASE guarantees json_each only runs on valid JSON (a malformed row must not break the whole list)
    where.push(`CASE WHEN json_valid(c.tags)
      THEN EXISTS (SELECT 1 FROM json_each(c.tags) t WHERE lower(t.value) = lower(?)) ELSE 0 END`);
    params.push(q.tag);
  }
  if (q.q) {
    // name, slug, or any text value inside the content (destination URL, titles, phone numbers, …).
    // File-key fields (fileKey, imageKeys, …) are skipped so a search for "o/" doesn't match every upload.
    const like = likePattern(q.q);
    where.push(`(c.name LIKE ? ESCAPE '\\' OR c.slug LIKE ? ESCAPE '\\' OR CASE WHEN json_valid(c.content)
      THEN EXISTS (SELECT 1 FROM json_tree(c.content) j
                   WHERE j.type = 'text' AND j.value LIKE ? ESCAPE '\\'
                     AND (j.key IS NULL OR j.key NOT LIKE '%Key') AND j.path NOT LIKE '%Keys')
      ELSE 0 END)`);
    params.push(like, like, like);
  }

  const whereSql = where.join(' AND ');
  const { limit, offset } = pageToLimitOffset(q);
  const db = c.env.DB;
  const [countRes, rowsRes] = await batch(db, [
    stmt(db, `SELECT COUNT(*) AS n FROM qr_codes c WHERE ${whereSql}`, ...params),
    stmt(
      db,
      `${CODE_SELECT} WHERE ${whereSql} ORDER BY ${ORDER_BY[q.sort]} LIMIT ? OFFSET ?`,
      ...params,
      limit,
      offset,
    ),
  ]);
  const total = (countRes.results[0] as { n: number } | undefined)?.n ?? 0;
  const items = (rowsRes.results as CodeRowWithDomain[]).map((row) =>
    toCodeSummary(row, { shortBase: c.env.SHORT_URL, domainHostname: row.domain_hostname }),
  );
  return json<ListCodesResponse>(c, { items, total });
});

// ───────────────────────── create ─────────────────────────

codesRoutes.post('/', requireOrg('editor'), async (c) => {
  const { org, plan, user } = getOrgContext(c);
  const env = c.env;
  const input = await readJson(c, CreateCodeInputSchema);
  const refs = await loadOrgRefs(env.DB, org.id);
  const p = prepareNewCode(input, { orgId: org.id, userId: user.id, plan, refs, now: Date.now() });
  // Fail fast (before slug lookups, Safe Browsing and PBKDF2); the INSERT guard below keeps it exact under races.
  await assertCanCreateCodes(env.DB, org.id, plan, p.row.mode);

  if (p.row.mode === 'dynamic') {
    if (p.customSlug) {
      if (!(await isSlugAvailable(env.DB, p.customSlug))) throw slugTaken();
      p.row.slug = p.customSlug;
    } else {
      p.row.slug = await generateUniqueSlug(env.DB);
    }
  }
  await assertCodeUrlsSafe(env, p.row.type, p.urls);
  if (p.password) applyPasswordHash(p, await pbkdf2Hash(p.password));

  let inserted: D1Result;
  try {
    inserted = await insertCodeStmt(env.DB, p.row, plan).run();
  } catch (err) {
    if (isSlugConflictError(err)) throw slugTaken();
    throw err;
  }
  if (changes(inserted) === 0) throw codeLimitError(plan, p.row.mode);

  await invalidate(env, p.row);
  return json<Code>(c, toApiCode(env, p.row), 201);
});

function slugTaken(): HttpError {
  const message = 'This short link is already taken. Try another one.';
  return new HttpError('conflict', message, { fields: { slug: message } });
}

// ───────────────────────── bulk ─────────────────────────

/** Distinct plain passwords hashed per bulk request (PBKDF2 is the only CPU-heavy step). */
const BULK_MAX_DISTINCT_PASSWORDS = 20;
/** Rows per D1 batch (each batch is one transaction). */
const BULK_INSERT_CHUNK = 50;

function rowError(row: number, err: unknown): BulkRowError {
  if (err instanceof HttpError) {
    return { row, message: err.message, ...(err.fields ? { fields: err.fields } : {}) };
  }
  if (err instanceof z.ZodError) {
    const fields = issuesToFields(err.issues);
    return { row, message: err.issues[0]?.message ?? 'Please check this row.', fields };
  }
  throw err;
}

codesRoutes.post('/bulk', requireOrg('editor'), async (c) => {
  const { org, plan, user } = getOrgContext(c);
  const env = c.env;
  const db = env.DB;
  const body = await readJson(c, BulkCreateInputSchema);
  // Whole-request gates first: plan expired / no bulk feature / too many rows → 402.
  assertBulkRows(plan, body.rows.length);

  const refs = await loadOrgRefs(db, org.id);
  const now = Date.now();
  const errors: BulkRowError[] = [];
  const prepared = new Map<number, PreparedCode>();

  // 1. Per-row validation (schema, features, settings, ownership).
  body.rows.forEach((raw, i) => {
    const parsed = CreateCodeInputSchema.safeParse(raw);
    if (!parsed.success) {
      errors.push(rowError(i, parsed.error));
      return;
    }
    try {
      prepared.set(
        i,
        prepareNewCode(parsed.data, { orgId: org.id, userId: user.id, plan, refs, now: now + i }),
      );
    } catch (err) {
      errors.push(rowError(i, err));
    }
  });
  const fail = (i: number, message: string, fields?: Record<string, string>) => {
    prepared.delete(i);
    errors.push({ row: i, message, ...(fields ? { fields } : {}) });
  };

  // 2. Total limit check up front (valid rows only) → 402 for the whole request, nothing is created.
  let dynamicCount = 0;
  let staticCount = 0;
  for (const p of prepared.values()) {
    if (p.row.mode === 'dynamic') dynamicCount++;
    else staticCount++;
  }
  await assertCanCreateCodeMix(db, org.id, plan, { dynamic: dynamicCount, static: staticCount });

  // 3. Custom slugs: unique within the upload and not taken.
  const seenSlugs = new Map<string, number>();
  for (const [i, p] of prepared) {
    if (!p.customSlug) continue;
    if (seenSlugs.has(p.customSlug)) {
      const message = `This short link is also used in row ${seenSlugs.get(p.customSlug)! + 1}.`;
      fail(i, message, { slug: message });
    } else seenSlugs.set(p.customSlug, i);
  }
  const taken = await findTakenSlugs(db, [...seenSlugs.keys()]);
  for (const [slug, i] of seenSlugs) {
    const p = prepared.get(i);
    if (!p) continue;
    if (taken.has(slug)) {
      const message = 'This short link is already taken. Try another one.';
      fail(i, message, { slug: message });
    } else p.row.slug = slug;
  }

  // 4. Generated slugs for the other dynamic rows (one availability query per round).
  const needSlug = [...prepared.values()].filter((p) => p.row.mode === 'dynamic' && !p.row.slug);
  const slugs = await generateUniqueSlugs(db, needSlug.length, new Set(seenSlugs.keys()));
  needSlug.forEach((p, k) => (p.row.slug = slugs[k]));

  // 5. URL safety for all rows at once (one blocklist query, batched Safe Browsing).
  const allUrls = [...prepared.values()].flatMap((p) => p.urls.map((u) => u.url));
  if (allUrls.length) {
    const issues = await findUnsafeUrls(env, allUrls, { allowContactLinks: true });
    const byUrl = new Map(issues.map((i) => [i.url, i]));
    for (const [i, p] of prepared) {
      for (const ref of p.urls) {
        const issue = byUrl.get(ref.url);
        // mailto:/tel: are only valid in link lists (other fields are http(s)-only by schema; double-check anyway)
        const contactOutsideLinks = p.row.type !== 'links' && /^(mailto|tel):/i.test(ref.url);
        if (issue || contactOutsideLinks) {
          const message = issue?.message ?? 'Links must start with http:// or https://.';
          fail(i, message, { [ref.field]: message });
          break;
        }
      }
    }
  }

  // 6. Passwords (deduplicated: the same password across rows is hashed once).
  const hashes = new Map<string, string>();
  for (const [i, p] of prepared) {
    if (!p.password) continue;
    let hash = hashes.get(p.password);
    if (!hash) {
      if (hashes.size >= BULK_MAX_DISTINCT_PASSWORDS) {
        const message = `Use at most ${BULK_MAX_DISTINCT_PASSWORDS} different passwords per upload.`;
        fail(i, message, { 'rules.password': message });
        continue;
      }
      hash = await pbkdf2Hash(p.password);
      hashes.set(p.password, hash);
    }
    applyPasswordHash(p, hash);
  }

  // 7. Insert in chunks. Each insert re-checks the plan limit inside SQL; if a chunk fails (e.g. a slug race),
  //    its rows are retried one by one so only the offending row reports an error.
  const created: { index: number; row: CodeRowWithDomain }[] = [];
  const entries = [...prepared.entries()].sort(([a], [b]) => a - b);
  const insertOne = async (i: number, p: PreparedCode) => {
    try {
      const res = await insertCodeStmt(db, p.row, plan).run();
      if (changes(res) === 0) fail(i, codeLimitError(plan, p.row.mode).message);
      else created.push({ index: i, row: p.row });
    } catch (err) {
      if (!isSlugConflictError(err)) throw err;
      const message = 'This short link is already taken. Try another one.';
      fail(i, message, { slug: message });
    }
  };
  for (let k = 0; k < entries.length; k += BULK_INSERT_CHUNK) {
    const chunk = entries.slice(k, k + BULK_INSERT_CHUNK);
    try {
      const results = await batch(
        db,
        chunk.map(([, p]) => insertCodeStmt(db, p.row, plan)),
      );
      results.forEach((res, j) => {
        const [i, p] = chunk[j];
        if (changes(res) === 0) fail(i, codeLimitError(plan, p.row.mode).message);
        else created.push({ index: i, row: p.row });
      });
    } catch (err) {
      if (!isSlugConflictError(err)) throw err;
      for (const [i, p] of chunk) await insertOne(i, p);
    }
  }

  // Custom slugs may have a cached "not found" on the scan path.
  for (const { row } of created) if (seenSlugs.has(row.slug ?? '')) await invalidate(env, row);

  created.sort((a, b) => a.index - b.index);
  errors.sort((a, b) => a.row - b.row);
  return json<BulkCreateResponse>(c, { created: created.map(({ row }) => toApiCode(env, row)), errors });
});

// ───────────────────────── batch actions ─────────────────────────

const NOT_FOUND_MESSAGE = 'This code does not exist or was deleted.';
const IN_TRASH_MESSAGE = 'Restore this code from the trash before editing it.';
const BLOCKED_MESSAGE = 'This code was blocked by our team. Contact support if you think this is a mistake.';

/**
 * One action on up to 200 codes (dashboard multi-select). Same rules as the single-code endpoints:
 * - editor+; every id is looked up inside the active org (others → "not found" error, never touched);
 * - an expired workspace is locked as a whole (requireOrg → 402 plan_expired, trash included); the check below only
 *   matters for callers that skip requireOrg;
 * - pause/activate: not on blocked or trashed codes; move: folder must be the org's, not on trashed codes;
 * - restore: counts against the plan like creating — too many for the plan → 402 for the whole request (nothing
 *   restored), and every UPDATE carries the SQL limit guard so it stays exact under concurrent requests;
 * - all writes run in ONE D1 batch (one transaction); changed dynamic codes drop their scan-cache entries.
 * A code already in the requested state counts as updated. Per-code problems are returned in `errors`.
 */
codesRoutes.post('/batch', requireOrg('editor'), async (c) => {
  const { org, plan } = getOrgContext(c);
  const env = c.env;
  const db = env.DB;
  const input = await readJson(c, BatchCodesInputSchema);
  const { ids, action } = input;
  if (action !== 'trash') assertNotExpired(plan);

  let folderId: string | null = null;
  if (action === 'move') {
    folderId = input.folderId ?? null;
    if (folderId) assertFolder(await loadOrgRefs(db, org.id), folderId);
  }

  // Load every requested code of this org (≤ 90 ids per statement, one batch).
  const loads: D1PreparedStatement[] = [];
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    loads.push(
      stmt(db, `${CODE_SELECT} WHERE c.org_id = ? AND c.id IN (${chunk.map(() => '?').join(',')})`, org.id, ...chunk),
    );
  }
  const rows = new Map<string, CodeRowWithDomain>();
  for (const res of await batch(db, loads)) {
    for (const row of res.results as CodeRowWithDomain[]) rows.set(row.id, row);
  }

  if (action === 'restore') {
    let dynamic = 0;
    let statics = 0;
    for (const row of rows.values()) {
      if (row.deleted_at === null) continue;
      if (row.mode === 'dynamic') dynamic++;
      else statics++;
    }
    await assertCanCreateCodeMix(db, org.id, plan, { dynamic, static: statics });
  }

  const now = Date.now();
  const errors: BatchCodeError[] = [];
  let unchanged = 0;
  const writes: { row: CodeRowWithDomain; statement: D1PreparedStatement; failMessage: string }[] = [];
  const changedLater = 'This code changed in the meantime. Reload and try again.';

  for (const id of ids) {
    const row = rows.get(id);
    if (!row) {
      errors.push({ id, message: NOT_FOUND_MESSAGE });
      continue;
    }
    if (action === 'pause' || action === 'activate') {
      const status: CodeStatus = action === 'pause' ? 'paused' : 'active';
      if (row.deleted_at !== null) errors.push({ id, message: IN_TRASH_MESSAGE });
      else if (row.status === 'blocked') errors.push({ id, message: BLOCKED_MESSAGE });
      else if (row.status === status) unchanged++;
      else
        writes.push({
          row,
          failMessage: changedLater,
          statement: stmt(
            db,
            `UPDATE qr_codes SET status = ?, updated_at = ?
              WHERE id = ? AND org_id = ? AND deleted_at IS NULL AND status <> 'blocked'`,
            status,
            now,
            row.id,
            org.id,
          ),
        });
    } else if (action === 'move') {
      if (row.deleted_at !== null) errors.push({ id, message: IN_TRASH_MESSAGE });
      else if (row.folder_id === folderId) unchanged++;
      else
        writes.push({
          row,
          failMessage: changedLater,
          statement: stmt(
            db,
            'UPDATE qr_codes SET folder_id = ?, updated_at = ? WHERE id = ? AND org_id = ? AND deleted_at IS NULL',
            folderId,
            now,
            row.id,
            org.id,
          ),
        });
    } else if (action === 'trash') {
      if (row.deleted_at !== null) unchanged++;
      else
        writes.push({
          row,
          failMessage: changedLater,
          statement: stmt(
            db,
            'UPDATE qr_codes SET deleted_at = ?, updated_at = ? WHERE id = ? AND org_id = ? AND deleted_at IS NULL',
            now,
            now,
            row.id,
            org.id,
          ),
        });
    } else {
      if (row.deleted_at === null) unchanged++;
      else {
        const guard = codeLimitGuard(org.id, plan, row.mode);
        writes.push({
          row,
          failMessage: codeLimitError(plan, row.mode).message,
          statement: stmt(
            db,
            `UPDATE qr_codes SET deleted_at = NULL, updated_at = ?
              WHERE id = ? AND org_id = ? AND deleted_at IS NOT NULL AND ${guard.sql}`,
            now,
            row.id,
            org.id,
            ...guard.params,
          ),
        });
      }
    }
  }

  const results = await batch(
    db,
    writes.map((w) => w.statement),
  );
  const changed: CodeRowWithDomain[] = [];
  results.forEach((res, i) => {
    if (changes(res) > 0) changed.push(writes[i].row);
    else errors.push({ id: writes[i].row.id, message: writes[i].failMessage });
  });

  // Status and trash changes affect the scan path; a folder move does not.
  if (action !== 'move') {
    await invalidateCodesCache(
      env,
      changed
        .filter((r) => r.mode === 'dynamic')
        .map((r) => ({ orgId: r.org_id, slug: r.slug, domainHostname: r.domain_hostname })),
    );
  }

  const order = new Map(ids.map((id, i) => [id, i]));
  errors.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  return json<BatchCodesResponse>(c, { updated: changed.length + unchanged, errors });
});

// ───────────────────────── read ─────────────────────────

codesRoutes.get('/:id', requireOrg(), async (c) => {
  const { org } = getOrgContext(c);
  const row = await loadCode(c.env.DB, org.id, codeId(c));
  return json<Code>(c, toApiCode(c.env, row));
});

codesRoutes.get('/:id/feedback', requireOrg(), async (c) => {
  const { org } = getOrgContext(c);
  const db = c.env.DB;
  const row = await loadCode(db, org.id, codeId(c));
  const q = readQuery(c, FeedbackQuerySchema);
  const { limit, offset } = pageToLimitOffset(q);
  const [agg, list] = await batch(db, [
    stmt(
      db,
      'SELECT COUNT(*) AS n, AVG(rating) AS avg FROM feedback WHERE code_id = ? AND org_id = ?',
      row.id,
      org.id,
    ),
    stmt(
      db,
      `SELECT * FROM feedback WHERE code_id = ? AND org_id = ? ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
      row.id,
      org.id,
      limit,
      offset,
    ),
  ]);
  const stats = agg.results[0] as { n: number; avg: number | null } | undefined;
  const items: FeedbackEntry[] = (list.results as FeedbackRow[]).map((f) => ({
    id: f.id,
    rating: f.rating,
    comment: f.comment,
    email: f.email,
    createdAt: f.created_at,
  }));
  return json<FeedbackListResponse>(c, {
    items,
    total: stats?.n ?? 0,
    average: stats?.avg === null || stats?.avg === undefined ? null : Math.round(stats.avg * 100) / 100,
  });
});

// ───────────────────────── update ─────────────────────────

codesRoutes.patch('/:id', requireOrg('editor'), async (c) => {
  const { org, plan } = getOrgContext(c);
  const env = c.env;
  const db = env.DB;
  const id = codeId(c);
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new HttpError('validation', 'Request body must be valid JSON.');
  }
  const input = parseOrThrow(UpdateCodeInputSchema, raw);
  const row = await loadCode(db, org.id, id);
  if (row.deleted_at !== null) throw conflict('Restore this code from the trash before editing it.');
  assertNotExpired(plan);

  // type & mode are immutable (a printed static code can't become dynamic and vice versa).
  const body = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  if (body.type !== undefined && body.type !== row.type) {
    const message = "A code's type can't be changed. Create a new code instead.";
    throw badRequest(message, { type: message });
  }
  if (body.mode !== undefined && body.mode !== row.mode) {
    const message =
      "Static and dynamic can't be switched after a code is created. Create a new code instead.";
    throw badRequest(message, { mode: message });
  }

  const dynamic = row.mode === 'dynamic';
  const sets: string[] = [];
  const params: SqlValue[] = [];
  const set = (col: string, value: SqlValue) => {
    sets.push(`${col} = ?`);
    params.push(value);
  };

  if (!dynamic) {
    // Clearing is fine; setting dynamic-only settings on a static code is not.
    assertStaticHasNoDynamicSettings({
      rules: input.rules,
      utm: input.utm,
      pixels: input.pixels,
      slug: input.slug !== undefined && input.slug !== row.slug ? input.slug : undefined,
      domainId: input.domainId,
    });
  }

  if (input.name !== undefined && input.name !== row.name) set('name', input.name);

  let content: unknown = parseJson<unknown>(row.content, {});
  if (input.content !== undefined) {
    content = parseContentOrThrow(row.type, input.content);
    assertOwnFiles(org.id, row.type, content);
    set('content', JSON.stringify(content));
  }

  if (input.design !== undefined) {
    assertStorableDesign(org.id, input.design);
    set('design', JSON.stringify(input.design));
  }

  const needsRefs = (input.folderId ?? null) !== null || (input.domainId ?? null) !== null;
  const refs = needsRefs ? await loadOrgRefs(db, org.id) : null;

  if (input.folderId !== undefined && input.folderId !== row.folder_id) {
    if (input.folderId) assertFolder(refs!, input.folderId);
    set('folder_id', input.folderId || null);
  }

  if (input.tags !== undefined) set('tags', JSON.stringify(input.tags));

  if (input.status !== undefined) {
    // Blocked codes stay blocked until our team unblocks them (admin route); users can't pause/unpause them.
    if (row.status === 'blocked') {
      throw forbidden('This code was blocked by our team. Contact support if you think this is a mistake.');
    }
    if (input.status !== row.status) set('status', input.status);
  }

  // Rules: merged into the stored rules; only new/changed settings are checked against the plan.
  // A new password is hashed last (PBKDF2 is the expensive step), after every other check passed.
  let rules: Rules = parseStoredRules(row.rules);
  const rulesChanged = input.rules !== undefined && dynamic;
  const newPassword = rulesChanged && typeof input.rules?.password === 'string' ? input.rules.password : null;
  if (rulesChanged && input.rules) {
    const changed = changedRules(rules, input.rules);
    assertRedirectRulesAllowed(row.type, changed);
    assertCodeFeatures(plan, { rules: changed });
    rules = mergeRules(rules, input.rules);
  }

  if (input.utm !== undefined && dynamic) {
    const next = hasUtm(input.utm) ? input.utm : null;
    if (next && stableJson(next) !== stableJson(parseJson(row.utm, null)))
      assertCodeFeatures(plan, { utm: next });
    set('utm', next ? JSON.stringify(next) : null);
  }
  if (input.pixels !== undefined && dynamic) {
    const next = hasPixels(input.pixels) ? input.pixels : null;
    if (next && stableJson(next) !== stableJson(parseJson(row.pixels, null)))
      assertCodeFeatures(plan, { pixels: next });
    set('pixels', next ? JSON.stringify(next) : null);
  }

  let newSlug: string | null = null;
  if (input.slug !== undefined && dynamic && input.slug !== row.slug) {
    assertCodeFeatures(plan, { slug: input.slug });
    const problem = customSlugProblem(input.slug);
    if (problem) throw badRequest(problem, { slug: problem });
    if (!(await isSlugAvailable(db, input.slug, row.id))) throw slugTaken();
    newSlug = input.slug;
    set('slug', newSlug);
  }

  let newDomainHostname: string | null | undefined;
  if (input.domainId !== undefined && dynamic && (input.domainId || null) !== row.domain_id) {
    if (input.domainId) {
      assertCodeFeatures(plan, { domainId: input.domainId });
      newDomainHostname = activeDomainHostname(refs!, input.domainId);
    } else newDomainHostname = null;
    set('domain_id', input.domainId || null);
  }

  // URL safety whenever the destinations may have changed (also re-checks the blocklist for unchanged ones).
  if (input.content !== undefined || (input.rules !== undefined && dynamic)) {
    await assertCodeUrlsSafe(
      env,
      row.type,
      collectDestinationUrls(row.type, content, dynamic ? rules : null),
    );
  }

  if (rulesChanged) {
    if (newPassword !== null) rules = { ...rules, passwordHash: await pbkdf2Hash(newPassword) };
    set('rules', JSON.stringify(rules));
  }
  if (sets.length === 0) return json<Code>(c, toApiCode(env, row));

  // A slug change: clear the old entry while the old slug still exists (the cache helper looks up every custom
  // domain of the org by slug), and again after the write below.
  if (newSlug !== null) await invalidate(env, row);
  set('updated_at', Date.now());
  try {
    await run(
      db,
      `UPDATE qr_codes SET ${sets.join(', ')} WHERE id = ? AND org_id = ?`,
      ...params,
      row.id,
      org.id,
    );
  } catch (err) {
    if (isSlugConflictError(err)) throw slugTaken();
    throw err;
  }

  // Drop the old cache entry (old slug/host) and the new one (a new slug may have a cached "not found").
  await invalidate(env, row);
  if (newSlug !== null || newDomainHostname !== undefined) {
    await invalidate(env, {
      mode: row.mode,
      slug: newSlug ?? row.slug,
      domain_hostname: newDomainHostname !== undefined ? newDomainHostname : row.domain_hostname,
    });
  }
  return json<Code>(c, toApiCode(env, await loadCode(db, org.id, row.id)));
});

// ───────────────────────── duplicate ─────────────────────────

async function readOptionalJson(c: Context<AppEnv>): Promise<unknown> {
  const text = await c.req.text();
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError('validation', 'Request body must be valid JSON.');
  }
}

codesRoutes.post('/:id/duplicate', requireOrg('editor'), async (c) => {
  const { org, plan, user } = getOrgContext(c);
  const env = c.env;
  const db = env.DB;
  const id = codeId(c);
  const body = parseOrThrow(DuplicateCodeInputSchema, await readOptionalJson(c));
  const src = await loadCode(db, org.id, id);
  if (src.deleted_at !== null) throw conflict('Restore this code from the trash before copying it.');
  if (src.status === 'blocked') throw forbidden("Blocked codes can't be copied.");
  // A copy is a new code: static link codes (url, email, …) can't be created any more, even by copying an old one.
  const modeIssue = isQrTypeId(src.type) ? modeProblem(src.type, src.mode) : null;
  if (modeIssue) throw badRequest(modeIssue, { mode: modeIssue });
  await assertCanCreateCodes(db, org.id, plan, src.mode);

  const dynamic = src.mode === 'dynamic';
  const rules = parseStoredRules(src.rules);
  const utm = parseJson<Utm | null>(src.utm, null);
  const pixels = parseJson<Pixels | null>(src.pixels, null);
  // The copy keeps the source's custom domain only while it is connected and the plan still includes custom
  // domains (otherwise it uses the default short host — it is a new link either way). Rules, UTM and pixels are
  // never dropped silently: a copy without its password would be a surprise, so those are plan-checked (402).
  const domain = src.domain_id
    ? await first<{ hostname: string; status: DomainStatus }>(
        db,
        'SELECT hostname, status FROM domains WHERE id = ? AND org_id = ?',
        src.domain_id,
        org.id,
      )
    : null;
  const keepDomain = dynamic && domain?.status === 'active' && canUse(plan, 'customDomain');
  if (dynamic) assertCodeFeatures(plan, { rules, utm, pixels });

  // Re-check destinations: the blocklist may have grown since the source was saved.
  const content = parseJson<unknown>(src.content, {});
  await assertCodeUrlsSafe(env, src.type, collectDestinationUrls(src.type, content, dynamic ? rules : null));

  const now = Date.now();
  const row: CodeRowWithDomain = {
    ...src,
    id: newId(),
    name: body.name ?? truncate(`Copy of ${src.name}`, CODE_NAME_MAX),
    // Never copy a custom slug (slugs are unique); the copy gets a fresh random one.
    slug: dynamic ? await generateUniqueSlug(db) : null,
    domain_id: keepDomain ? src.domain_id : null,
    domain_hostname: keepDomain ? (domain?.hostname ?? null) : null,
    scan_count: 0,
    last_scan_at: null,
    blocked_reason: null,
    created_by: user.id,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  };
  let res: D1Result;
  try {
    res = await insertCodeStmt(db, row, plan).run();
  } catch (err) {
    if (isSlugConflictError(err)) throw conflict('Please try again.');
    throw err;
  }
  if (changes(res) === 0) throw codeLimitError(plan, row.mode);
  await invalidate(env, row);
  return json<Code>(c, toApiCode(env, row), 201);
});

// ───────────────────────── trash / restore / delete ─────────────────────────

codesRoutes.delete('/:id', requireOrg('editor'), async (c) => {
  const { org } = getOrgContext(c);
  const env = c.env;
  const id = codeId(c);
  const { permanent } = readQuery(c, DeleteCodeQuerySchema);
  const row = await loadCode(env.DB, org.id, id);

  if (permanent) {
    if (row.deleted_at === null) throw conflict('Move the code to the trash before deleting it for good.');
    // Invalidate first: the cache helper resolves the org's custom domains through the (still existing) row.
    await invalidate(env, row);
    await purgeCodes(env, org.id, [row]);
    return ok(c);
  }
  if (row.deleted_at === null) {
    const now = Date.now();
    await run(
      env.DB,
      'UPDATE qr_codes SET deleted_at = ?, updated_at = ? WHERE id = ? AND org_id = ? AND deleted_at IS NULL',
      now,
      now,
      row.id,
      org.id,
    );
    await invalidate(env, row);
  }
  return ok(c);
});

codesRoutes.post('/:id/restore', requireOrg('editor'), async (c) => {
  const { org, plan } = getOrgContext(c);
  const env = c.env;
  const row = await loadCode(env.DB, org.id, codeId(c));
  if (row.deleted_at === null) return json<Code>(c, toApiCode(env, row));

  assertNotExpired(plan);
  // Restoring counts against the plan like creating: the guard keeps it exact under concurrency.
  const guard = codeLimitGuard(org.id, plan, row.mode);
  const res = await run(
    env.DB,
    `UPDATE qr_codes SET deleted_at = NULL, updated_at = ?
      WHERE id = ? AND org_id = ? AND deleted_at IS NOT NULL AND ${guard.sql}`,
    Date.now(),
    row.id,
    org.id,
    ...guard.params,
  );
  if (changes(res) === 0) throw codeLimitError(plan, row.mode);
  await invalidate(env, row);
  return json<Code>(c, toApiCode(env, await loadCode(env.DB, org.id, row.id)));
});

// ───────────────────────── permanent deletion (shared with the cron trash purge) ─────────────────────────

/** Uploaded files referenced by a code (content keys + design logo) that belong to the org. */
function codeFileKeys(orgId: string, row: Pick<CodeRow, 'type' | 'content' | 'design'>): string[] {
  const keys = fileKeysOf(row.type, parseJson<unknown>(row.content, {}));
  const logoKey = parseJson<{ logo?: { key?: unknown } } | null>(row.design, null)?.logo?.key;
  if (typeof logoKey === 'string') keys.push(logoKey);
  return [...new Set(keys.filter((k) => k.startsWith(`o/${orgId}/`)))];
}

/**
 * Permanently deletes codes of one org: rows, their scans (raw and rolled up) and feedback, then (best effort) the uploaded files that
 * nothing else references any more — other codes (trash included), saved templates or the org's brand kit
 * — giving their bytes back to the org's storage counter. Their slugs are retired for good (lib/slug.ts: nobody can
 * take over the printed codes). Exported so other routes can reuse it.
 */
export async function purgeCodes(
  env: Env,
  orgId: string,
  rows: Pick<CodeRow, 'id' | 'type' | 'content' | 'design'>[],
): Promise<void> {
  if (rows.length === 0) return;
  const db = env.DB;
  const now = Date.now();
  const statements: D1PreparedStatement[] = [];
  for (const r of rows) {
    statements.push(
      stmt(db, 'DELETE FROM feedback WHERE code_id = ? AND org_id = ?', r.id, orgId),
      stmt(db, 'DELETE FROM scans WHERE code_id = ? AND org_id = ?', r.id, orgId),
      stmt(db, 'DELETE FROM scan_daily WHERE code_id = ? AND org_id = ?', r.id, orgId),
      retireSlugsStatement(db, 'id = ? AND org_id = ?', [r.id, orgId], now),
      stmt(db, 'DELETE FROM qr_codes WHERE id = ? AND org_id = ?', r.id, orgId),
    );
  }
  await batch(db, statements);
  await deleteUnreferencedFiles(env, orgId, [...new Set(rows.flatMap((r) => codeFileKeys(orgId, r)))]);
}

export type { UrlRef };
