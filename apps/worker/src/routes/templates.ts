/**
 * Saved designs ("templates", owner: W-CODES), mounted at `/api/templates`. Contract: packages/shared/src/api/folders.ts.
 *
 *   GET    /       ListResponse<DesignTemplate>, newest first               viewer+
 *   POST   /       CreateTemplateInput → DesignTemplate                     editor+ (templates feature)
 *   DELETE /:id    → { ok }                                                 editor+
 *                  (its logo upload is deleted too when no code, template or brand kit uses it any more)
 *
 * The design is validated with the shared DesignSchema and normalised (defaults, ecc 'H' with a logo). A logo must
 * be one of the org's own uploads, an http(s) URL or an image data URL — never a browser-only `blob:` URL.
 */
import {
  CreateTemplateInputSchema,
  idParam,
  normalizeDesign,
  type DesignTemplate,
  type ListResponse,
} from '@qrforge/shared';
import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { assertFeature, getOrgContext, requireOrg } from '../lib/context';
import { all, changes, count, first, parseJson, run, toTemplate, type TemplateRow } from '../lib/db';
import { HttpError, json, notFound, ok, readJson } from '../lib/http';
import { newId } from '../lib/ids';
import { deleteUnreferencedFiles, designFileKeys } from '../lib/storage';
import { assertStorableDesign } from './codes';

export const templatesRoutes = new Hono<AppEnv>();

/** Sanity cap (not a plan limit). */
export const MAX_TEMPLATES_PER_ORG = 100;

templatesRoutes.get('/', requireOrg(), async (c) => {
  const { org } = getOrgContext(c);
  const rows = await all<TemplateRow>(
    c.env.DB,
    'SELECT * FROM design_templates WHERE org_id = ? ORDER BY created_at DESC, id DESC',
    org.id,
  );
  const items = rows.map(toTemplate);
  return json<ListResponse<DesignTemplate>>(c, { items, total: items.length });
});

templatesRoutes.post('/', requireOrg('editor'), async (c) => {
  const { org, plan } = getOrgContext(c);
  assertFeature(plan, 'templates');
  const db = c.env.DB;
  const input = await readJson(c, CreateTemplateInputSchema);
  const design = normalizeDesign(input.design);
  assertStorableDesign(org.id, design);
  if (
    (await count(db, 'SELECT COUNT(*) AS n FROM design_templates WHERE org_id = ?', org.id)) >=
    MAX_TEMPLATES_PER_ORG
  ) {
    throw new HttpError(
      'conflict',
      `You can save up to ${MAX_TEMPLATES_PER_ORG} designs. Delete one to save another.`,
    );
  }
  const row: TemplateRow = {
    id: newId(),
    org_id: org.id,
    name: input.name,
    design: JSON.stringify(design),
    created_at: Date.now(),
  };
  await run(
    db,
    'INSERT INTO design_templates (id, org_id, name, design, created_at) VALUES (?, ?, ?, ?, ?)',
    row.id,
    row.org_id,
    row.name,
    row.design,
    row.created_at,
  );
  return json<DesignTemplate>(c, toTemplate(row), 201);
});

templatesRoutes.delete('/:id', requireOrg('editor'), async (c) => {
  const { org } = getOrgContext(c);
  const id = idParam.safeParse(c.req.param('id'));
  if (!id.success) throw notFound('This design does not exist.');
  const row = await first<Pick<TemplateRow, 'design'>>(
    c.env.DB,
    'SELECT design FROM design_templates WHERE id = ? AND org_id = ?',
    id.data,
    org.id,
  );
  const res = await run(
    c.env.DB,
    'DELETE FROM design_templates WHERE id = ? AND org_id = ?',
    id.data,
    org.id,
  );
  if (changes(res) === 0) throw notFound('This design does not exist.');
  // The template's logo goes too, unless a code, another template or the brand kit still uses it.
  if (row) await deleteUnreferencedFiles(c.env, org.id, designFileKeys(parseJson<unknown>(row.design, null)));
  return ok(c);
});
