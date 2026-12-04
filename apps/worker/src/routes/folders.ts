/**
 * Folders (owner: W-CODES), mounted at `/api/folders`. Contract: packages/shared/src/api/folders.ts.
 *
 *   GET    /       all folders of the org, sorted by name, with non-trashed code counts   viewer+
 *   POST   /       FolderInput → Folder                                                  editor+ (folders feature)
 *   PATCH  /:id    FolderInput → Folder                                                  editor+ (folders feature)
 *   DELETE /:id    → { ok } — the folder's codes move to "no folder" (trash included)     editor+
 *
 * Names are unique per org (case-insensitive) so the folder picker never shows two identical entries.
 */
import { FolderInputSchema, idParam, type Folder, type ListResponse } from '@qrforge/shared';
import { Hono, type Context } from 'hono';
import type { AppEnv } from '../env';
import { assertFeature, getOrgContext, requireOrg } from '../lib/context';
import { batch, count, first, stmt, toFolder, type FolderRow } from '../lib/db';
import { HttpError, json, notFound, ok, readJson } from '../lib/http';
import { newId } from '../lib/ids';

export const foldersRoutes = new Hono<AppEnv>();

/** Sanity cap (not a plan limit): keeps the folder picker usable and queries small. */
export const MAX_FOLDERS_PER_ORG = 200;

type FolderWithCount = FolderRow & { code_count: number };

const FOLDER_SELECT = `SELECT f.*,
  (SELECT COUNT(*) FROM qr_codes q WHERE q.folder_id = f.id AND q.org_id = f.org_id AND q.deleted_at IS NULL) AS code_count
  FROM folders f`;

function folderId(c: Context<AppEnv>): string {
  const r = idParam.safeParse(c.req.param('id'));
  if (!r.success) throw notFound('This folder does not exist.');
  return r.data;
}

async function loadFolder(db: D1Database, orgId: string, id: string): Promise<FolderWithCount> {
  const row = await first<FolderWithCount>(db, `${FOLDER_SELECT} WHERE f.id = ? AND f.org_id = ?`, id, orgId);
  if (!row) throw notFound('This folder does not exist.');
  return row;
}

async function assertNameFree(db: D1Database, orgId: string, name: string, exceptId?: string): Promise<void> {
  const clash = await first<{ id: string }>(
    db,
    'SELECT id FROM folders WHERE org_id = ? AND name = ? COLLATE NOCASE AND id != ?',
    orgId,
    name,
    exceptId ?? '',
  );
  if (clash) {
    const message = 'A folder with this name already exists.';
    throw new HttpError('conflict', message, { fields: { name: message } });
  }
}

foldersRoutes.get('/', requireOrg(), async (c) => {
  const { org } = getOrgContext(c);
  const rows = await c.env.DB.prepare(
    `${FOLDER_SELECT} WHERE f.org_id = ? ORDER BY f.name COLLATE NOCASE, f.id`,
  )
    .bind(org.id)
    .all<FolderWithCount>();
  const items = (rows.results ?? []).map(toFolder);
  return json<ListResponse<Folder>>(c, { items, total: items.length });
});

foldersRoutes.post('/', requireOrg('editor'), async (c) => {
  const { org, plan } = getOrgContext(c);
  assertFeature(plan, 'folders');
  const db = c.env.DB;
  const { name } = await readJson(c, FolderInputSchema);
  if (
    (await count(db, 'SELECT COUNT(*) AS n FROM folders WHERE org_id = ?', org.id)) >= MAX_FOLDERS_PER_ORG
  ) {
    throw new HttpError(
      'conflict',
      `You can have up to ${MAX_FOLDERS_PER_ORG} folders. Delete one to add another.`,
    );
  }
  await assertNameFree(db, org.id, name);
  const row: FolderRow = { id: newId(), org_id: org.id, name, created_at: Date.now() };
  await stmt(
    db,
    'INSERT INTO folders (id, org_id, name, created_at) VALUES (?, ?, ?, ?)',
    row.id,
    row.org_id,
    row.name,
    row.created_at,
  ).run();
  return json<Folder>(c, toFolder({ ...row, code_count: 0 }), 201);
});

foldersRoutes.patch('/:id', requireOrg('editor'), async (c) => {
  const { org, plan } = getOrgContext(c);
  assertFeature(plan, 'folders');
  const db = c.env.DB;
  const id = folderId(c);
  const { name } = await readJson(c, FolderInputSchema);
  const row = await loadFolder(db, org.id, id);
  if (name !== row.name) {
    await assertNameFree(db, org.id, name, row.id);
    await stmt(db, 'UPDATE folders SET name = ? WHERE id = ? AND org_id = ?', name, row.id, org.id).run();
  }
  return json<Folder>(c, toFolder({ ...row, name }));
});

foldersRoutes.delete('/:id', requireOrg('editor'), async (c) => {
  const { org } = getOrgContext(c);
  const db = c.env.DB;
  const row = await loadFolder(db, org.id, folderId(c));
  // Deleting is always allowed (even without the feature) so an expired workspace can still tidy up.
  await batch(db, [
    stmt(db, 'UPDATE qr_codes SET folder_id = NULL WHERE folder_id = ? AND org_id = ?', row.id, org.id),
    stmt(db, 'DELETE FROM folders WHERE id = ? AND org_id = ?', row.id, org.id),
  ]);
  return ok(c);
});
