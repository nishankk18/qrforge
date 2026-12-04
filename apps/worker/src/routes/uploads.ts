/**
 * File uploads (owner: W-CODES), mounted at `/api/uploads`. Contract: packages/shared/src/api/folders.ts.
 *
 *   POST /   multipart `file` + `purpose` (logo|pdf|image|audio|video|avatar|attachment) → UploadResult   editor+
 *
 * - Size and type limits per purpose come from the shared UPLOAD_RULES.
 * - The stored Content-Type is what the BYTES are (magic-byte sniffing: PNG, JPEG, WebP, GIF, PDF, MP3, MP4) — the
 *   browser-declared type and the file name are never trusted. Anything that does not match the purpose → 415.
 * - Keys are `o/<orgId>/<id>.<ext>` (public via GET /f/<key>, see routes/files.ts).
 * - Storage quota: the file's bytes are reserved on `orgs.storage_bytes` (plan limit `storageBytes`) before the R2
 *   write — over quota → 402 plan_limit {limit:'storageBytes'}; a failed write gives the bytes back. Files nothing
 *   references are removed again by the clean-ups in lib/storage.ts and the nightly orphan sweep (cron.ts).
 *
 * SVG (logos only): SVG is a document format that can carry scripts, event handlers, external references and XML
 * entity tricks. Rewriting ("sanitizing") SVG safely needs a real XML parser, which the Workers runtime doesn't ship
 * and which would not fit the 10 ms CPU budget. So SVG logos are accepted only when they pass a strict ALLOWLIST
 * check — known-inert drawing elements and attributes, internal `#id` / embedded raster `data:image` references only,
 * no scripts, event handlers, foreignObject, animation, links, external URLs, `@import`, DOCTYPE subsets or entities —
 * and are otherwise REJECTED (never modified) with a hint to export a PNG instead. As a backstop, files are served
 * with `X-Content-Type-Options: nosniff` and a sandboxing CSP for SVG (src/index.ts), and logos are only ever drawn
 * through <img>/<image>, where scripts never run. SVG is refused for every other purpose (landing-page images,
 * avatars, attachments).
 */
import {
  MIME_EXTENSIONS,
  UPLOAD_RULES,
  UploadPurposeSchema,
  formatStorage,
  safeFileName,
  trimTrailingSlashes,
  type UploadPurpose,
  type UploadResult,
} from '@qrforge/shared';
import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { assertNotExpired, getOrgContext, requireOrg } from '../lib/context';
import { first } from '../lib/db';
import { HttpError, badRequest, json, planLimit } from '../lib/http';
import { newId } from '../lib/ids';
import { releaseStorage, reserveStorage } from '../lib/storage';

export const uploadsRoutes = new Hono<AppEnv>();

const MB = 1024 * 1024;
/** Largest per-purpose limit plus multipart overhead: bigger requests are refused before the body is read. */
const MAX_REQUEST_BYTES = Math.max(...Object.values(UPLOAD_RULES).map((r) => r.maxBytes)) + MB;
/** SVG logos are scanned as text; keep them small (real logos are a few KB). */
export const SVG_MAX_BYTES = 1 * MB;

// ───────────────────────── magic bytes ─────────────────────────

function ascii(b: Uint8Array, start: number, end: number): string {
  let s = '';
  for (let i = start; i < end && i < b.length; i++) s += String.fromCharCode(b[i]);
  return s;
}

function startsWith(b: Uint8Array, sig: readonly number[], offset = 0): boolean {
  if (b.length < offset + sig.length) return false;
  for (let i = 0; i < sig.length; i++) if (b[offset + i] !== sig[i]) return false;
  return true;
}

/** ISO base media brands we accept as MP4 video (QuickTime `qt  `, audio-only `M4A ` etc. are refused). */
const MP4_BRANDS = new Set([
  'isom',
  'iso2',
  'iso3',
  'iso4',
  'iso5',
  'iso6',
  'mp41',
  'mp42',
  'avc1',
  'M4V ',
  'M4VP',
  'mmp4',
  'dash',
  'MSNV',
  'NDAS',
  '3gp4',
  '3gp5',
]);

/**
 * Detects the file type from its first bytes (pass at least the first 1 KB). Returns a MIME type from
 * MIME_EXTENSIONS, or null for anything unknown. SVG is text and is detected separately (looksLikeSvg).
 */
export function sniffMime(head: Uint8Array): string | null {
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(head, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 12) === 'WEBP') return 'image/webp';
  const gif = ascii(head, 0, 6);
  if (gif === 'GIF87a' || gif === 'GIF89a') return 'image/gif';
  if (ascii(head, 4, 8) === 'ftyp') return MP4_BRANDS.has(ascii(head, 8, 12)) ? 'video/mp4' : null;
  // PDF readers accept the header anywhere in the first 1 KB (some generators prepend a few bytes).
  if (ascii(head, 0, Math.min(head.length, 1024)).includes('%PDF-')) return 'application/pdf';
  if (ascii(head, 0, 3) === 'ID3') return 'audio/mpeg';
  // Bare MPEG audio frame: 11-bit sync, a valid version and Layer III (rules out JPEG/AAC headers).
  if (head.length >= 4 && head[0] === 0xff && (head[1] & 0xe0) === 0xe0) {
    const version = (head[1] >> 3) & 0x03; // 01 = reserved
    const layer = (head[1] >> 1) & 0x03; // 01 = Layer III
    const bitrate = head[2] >> 4; // 1111 = bad
    const sampleRate = (head[2] >> 2) & 0x03; // 11 = reserved
    if (version !== 0x01 && layer === 0x01 && bitrate !== 0x0f && sampleRate !== 0x03) return 'audio/mpeg';
  }
  return null;
}

/** Cheap pre-check: text that starts (after BOM, XML prolog, comments, whitespace) with an <svg element. */
export function looksLikeSvg(head: Uint8Array): boolean {
  const text = new TextDecoder('utf-8', { fatal: false, ignoreBOM: false })
    .decode(head)
    .replace(/^\uFEFF/, '');
  const stripped = text
    .replace(/^\s*<\?xml[^>]*\?>/i, '')
    .replace(/^(\s*<!--[\s\S]*?-->)*/, '')
    .replace(/^\s*<!DOCTYPE[^>[]*>/i, '')
    .replace(/^(\s*<!--[\s\S]*?-->)*/, '')
    .trimStart();
  return /^<(svg:)?svg[\s>/]/.test(stripped);
}

// ───────────────────────── SVG allowlist check ─────────────────────────

/** Inert SVG drawing elements (compared lower-cased, without the `svg:` prefix). */
const SVG_ELEMENTS = new Set(
  [
    'svg',
    'g',
    'defs',
    'symbol',
    'use',
    'title',
    'desc',
    'metadata',
    'style',
    'path',
    'rect',
    'circle',
    'ellipse',
    'line',
    'polyline',
    'polygon',
    'text',
    'tspan',
    'textPath',
    'clipPath',
    'mask',
    'pattern',
    'marker',
    'linearGradient',
    'radialGradient',
    'stop',
    'image',
    'filter',
    'feBlend',
    'feColorMatrix',
    'feComponentTransfer',
    'feComposite',
    'feDiffuseLighting',
    'feDisplacementMap',
    'feDistantLight',
    'feDropShadow',
    'feFlood',
    'feFuncA',
    'feFuncB',
    'feFuncG',
    'feFuncR',
    'feGaussianBlur',
    'feMerge',
    'feMergeNode',
    'feMorphology',
    'feOffset',
    'fePointLight',
    'feSpecularLighting',
    'feSpotLight',
    'feTile',
    'feTurbulence',
  ].map((e) => e.toLowerCase()),
);

/** Editor metadata namespaces (Inkscape, Illustrator, RDF) — inert in browsers. */
const METADATA_PREFIXES = new Set(['rdf', 'cc', 'dc', 'sodipodi', 'inkscape', 'i', 'x', 'sketch', 'serif']);

/** Decodes numeric/named character references so `&#106;avascript:` can't slip through the checks. */
function decodeEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);?/gi, (_, h: string) =>
      String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff)),
    )
    .replace(/&#(\d+);?/g, (_, d: string) => String.fromCodePoint(Math.min(parseInt(d, 10), 0x10ffff)))
    .replace(/&colon;/gi, ':')
    .replace(/&tab;|&newline;/gi, '');
}

/** Lower-cased, entity-decoded, whitespace/control-free form used for scheme checks. */
function compact(value: string): string {
  return (
    decodeEntities(value)
      // eslint-disable-next-line no-control-regex -- removing control characters is the point
      .replace(/[\u0000- \u007f-\u009f]+/g, '')
      .toLowerCase()
  );
}

const DANGEROUS_SCHEMES = /(javascript|vbscript|livescript|data:text\/html|data:application|data:image\/svg)/;

/** Problem with CSS text (style element or attribute), or null. Only `url(#id)` references are allowed. */
function cssProblem(css: string): string | null {
  const c = compact(css.replace(/\/\*[\s\S]*?\*\//g, ''));
  if (c.includes('@import')) return 'it imports other files';
  if (/expression\(|behavior:|-moz-binding|javascript:|vbscript:/.test(c)) return 'it contains scripts';
  const urls = c.match(/url\(([^)]*)\)/g) ?? [];
  for (const u of urls) if (!/^url\(['"]?#/.test(u)) return 'it loads external files';
  return null;
}

const RASTER_DATA_URL = /^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=]*$/;

const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';
/** Namespaces that would turn inert-looking elements/attributes into live HTML, event handlers or XSLT. */
const DANGEROUS_NAMESPACES = new Set([
  'http://www.w3.org/1999/xhtml',
  'http://www.w3.org/2001/xml-events',
  'http://www.w3.org/1999/XSL/Transform',
  'http://www.w3.org/1998/Math/MathML',
]);

/**
 * Namespace declarations decide what a prefix MEANS: `xmlns:rdf="http://www.w3.org/2000/svg"` would make
 * `<rdf:script>` a real SVG script. Only allow the SVG namespace as default / `svg:`, and never bind HTML,
 * XML-Events, XSLT or MathML.
 */
function namespaceProblem(name: string, value: string): string | null {
  const v = value.trim();
  if (name === 'xmlns') return v === SVG_NS ? null : 'it uses an unsupported XML namespace';
  const prefix = name.slice('xmlns:'.length).toLowerCase();
  if (DANGEROUS_NAMESPACES.has(v)) return 'it uses an unsupported XML namespace';
  if (prefix === 'svg') return v === SVG_NS ? null : 'it uses an unsupported XML namespace';
  if (v === SVG_NS) return 'it uses an unsupported XML namespace';
  if (prefix === 'xlink' && v !== XLINK_NS) return 'it uses an unsupported XML namespace';
  return null;
}

function attributeProblem(element: string, name: string, value: string): string | null {
  const n = name.toLowerCase();
  if (n === 'xmlns' || n.startsWith('xmlns:')) return namespaceProblem(name === 'xmlns' ? 'xmlns' : n, value);
  const local = n.includes(':') ? n.slice(n.indexOf(':') + 1) : n;
  if (local.startsWith('on')) return 'it contains scripts';
  if (n === 'xml:base') return 'it changes where links point';
  const v = compact(value);
  if (local === 'href' || local === 'src') {
    if (v.startsWith('#')) return null;
    if (element === 'image' && RASTER_DATA_URL.test(v)) return null;
    return 'it links to external files';
  }
  if (local === 'style') return cssProblem(value);
  if (DANGEROUS_SCHEMES.test(v)) return 'it contains scripts';
  if (v.includes('url(') && !/^url\(['"]?#[^)]*\)/.test(v.slice(v.indexOf('url('))))
    return 'it loads external files';
  return null;
}

/**
 * Validates an SVG document against the allowlist. Returns a plain-language reason when it must be rejected, or
 * null when it is safe to store as-is. Hand-written scanner (no regex backtracking over the whole document).
 */
export function svgProblem(svg: string): string | null {
  const text = svg.replace(/^\uFEFF/, '');
  const n = text.length;
  const stack: string[] = [];
  let i = 0;
  let sawRoot = false;
  let rootClosed = false;
  let styleText = '';

  const inStyle = () => stack[stack.length - 1] === 'style';

  while (i < n) {
    const lt = text.indexOf('<', i);
    const chunk = lt === -1 ? text.slice(i) : text.slice(i, lt);
    if (inStyle()) styleText += chunk;
    else if (!sawRoot && chunk.trim()) return 'it is not a valid SVG file';
    if (lt === -1) break;

    if (text.startsWith('<!--', lt)) {
      const end = text.indexOf('-->', lt + 4);
      if (end === -1) return 'it is not a valid SVG file';
      i = end + 3;
      continue;
    }
    if (text.startsWith('<![CDATA[', lt)) {
      const end = text.indexOf(']]>', lt + 9);
      if (end === -1 || !inStyle()) return 'it is not a valid SVG file';
      styleText += text.slice(lt + 9, end);
      i = end + 3;
      continue;
    }
    if (text.startsWith('<?', lt)) {
      const end = text.indexOf('?>', lt + 2);
      if (end === -1) return 'it is not a valid SVG file';
      const target = /^<\?([^\s?]+)/.exec(text.slice(lt, Math.min(end + 2, lt + 64)))?.[1] ?? '';
      if (target.toLowerCase() !== 'xml' || sawRoot) return 'it contains processing instructions';
      i = end + 2;
      continue;
    }
    if (text.startsWith('<!', lt)) {
      const end = text.indexOf('>', lt + 2);
      if (end === -1) return 'it is not a valid SVG file';
      const decl = text.slice(lt, end + 1);
      if (!/^<!DOCTYPE\s/i.test(decl) || sawRoot) return 'it is not a valid SVG file';
      if (decl.includes('[') || /<!ENTITY/i.test(decl)) return 'it defines XML entities';
      i = end + 1;
      continue;
    }

    // closing tag
    if (text[lt + 1] === '/') {
      const m = /^<\/([A-Za-z_][\w:.-]*)\s*>/.exec(text.slice(lt, lt + 200));
      if (!m) return 'it is not a valid SVG file';
      const name = m[1].toLowerCase().replace(/^svg:/, '');
      if (stack.pop() !== name) return 'it is not a valid SVG file';
      if (stack.length === 0) rootClosed = true;
      if (name === 'style') {
        const problem = cssProblem(styleText);
        if (problem) return problem;
        styleText = '';
      }
      i = lt + m[0].length;
      continue;
    }

    // start tag: name
    const nameMatch = /^<([A-Za-z_][\w:.-]*)/.exec(text.slice(lt, lt + 200));
    if (!nameMatch) return 'it is not a valid SVG file';
    const rawName = nameMatch[1];
    const lower = rawName.toLowerCase();
    const prefix = lower.includes(':') ? lower.slice(0, lower.indexOf(':')) : '';
    const local = prefix === 'svg' ? lower.slice(4) : lower;
    const isMetadata = prefix !== '' && prefix !== 'svg';
    if ((!sawRoot && local !== 'svg') || rootClosed) return 'it is not a valid SVG file';
    if (isMetadata ? !METADATA_PREFIXES.has(prefix) : !SVG_ELEMENTS.has(local)) {
      return `it contains a <${rawName}> element`;
    }
    if (inStyle()) return 'it is not a valid SVG file';
    sawRoot = true;

    // attributes
    let j = lt + nameMatch[0].length;
    let selfClosing = false;
    for (;;) {
      while (j < n && /\s/.test(text[j])) j++;
      if (j >= n) return 'it is not a valid SVG file';
      if (text[j] === '>') {
        j++;
        break;
      }
      if (text.startsWith('/>', j)) {
        selfClosing = true;
        j += 2;
        break;
      }
      const attr = /^[^\s=/>"'<]+/.exec(text.slice(j, j + 200));
      if (!attr) return 'it is not a valid SVG file';
      const attrName = attr[0];
      j += attrName.length;
      while (j < n && /\s/.test(text[j])) j++;
      if (text[j] !== '=') return 'it is not a valid SVG file';
      j++;
      while (j < n && /\s/.test(text[j])) j++;
      const quote = text[j];
      if (quote !== '"' && quote !== "'") return 'it is not a valid SVG file';
      const close = text.indexOf(quote, j + 1);
      if (close === -1) return 'it is not a valid SVG file';
      const value = text.slice(j + 1, close);
      if (value.includes('<')) return 'it is not a valid SVG file';
      j = close + 1;
      if (!isMetadata) {
        const problem = attributeProblem(local, attrName, value);
        if (problem) return problem;
      } else if (/^xmlns(:|$)/i.test(attrName)) {
        const problem = namespaceProblem(
          attrName.toLowerCase() === 'xmlns' ? 'xmlns' : attrName.toLowerCase(),
          value,
        );
        if (problem) return problem;
      } else if (/^on/i.test(attrName) || DANGEROUS_SCHEMES.test(compact(value))) {
        return 'it contains scripts';
      }
    }
    if (!selfClosing) stack.push(isMetadata ? lower : local);
    else if (stack.length === 0) rootClosed = true;
    i = j;
  }
  if (!sawRoot) return 'it is not a valid SVG file';
  if (stack.length) return 'it is not a valid SVG file';
  return null;
}

// ───────────────────────── route ─────────────────────────

function fileField(message: string) {
  return badRequest(message, { file: message });
}

uploadsRoutes.post('/', requireOrg('editor'), async (c) => {
  const { org, plan, user } = getOrgContext(c);
  assertNotExpired(plan);

  const declaredLength = Number(c.req.header('Content-Length') ?? '0');
  if (Number.isFinite(declaredLength) && declaredLength > MAX_REQUEST_BYTES) {
    throw new HttpError('payload_too_large', 'The file is too large.');
  }
  if (!/^multipart\/form-data/i.test(c.req.header('Content-Type') ?? '')) {
    throw new HttpError('unsupported_media_type', 'Send the file as multipart/form-data.');
  }
  let form: FormData;
  try {
    form = await c.req.formData();
  } catch {
    throw badRequest('The upload could not be read. Please try again.');
  }

  const purposeParsed = UploadPurposeSchema.safeParse(form.get('purpose'));
  if (!purposeParsed.success) {
    const message = 'Choose what the file is for.';
    throw badRequest(message, { purpose: message });
  }
  const purpose: UploadPurpose = purposeParsed.data;
  const rule = UPLOAD_RULES[purpose];

  const file = form.get('file');
  if (!file || typeof file === 'string') throw fileField('Choose a file to upload.');
  if (file.size === 0) throw fileField('This file is empty.');
  if (file.size > rule.maxBytes) {
    throw new HttpError('payload_too_large', `This file is too large. Allowed: ${rule.label}.`, {
      fields: { file: `This file is too large. Allowed: ${rule.label}.` },
    });
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  let contentType = sniffMime(bytes.subarray(0, 1024));
  if (!contentType && rule.mimeTypes.includes('image/svg+xml') && looksLikeSvg(bytes.subarray(0, 1024))) {
    if (bytes.byteLength > SVG_MAX_BYTES) {
      throw new HttpError('payload_too_large', 'SVG logos can be up to 1 MB. Try a PNG instead.');
    }
    let svg: string;
    try {
      svg = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
    } catch {
      throw new HttpError(
        'unsupported_media_type',
        'This SVG file could not be read. Try exporting it as PNG.',
      );
    }
    const problem = svgProblem(svg);
    if (problem) {
      throw new HttpError(
        'unsupported_media_type',
        `This SVG can't be used because ${problem}. Try exporting it as PNG.`,
        {
          fields: { file: `This SVG can't be used because ${problem}.` },
        },
      );
    }
    contentType = 'image/svg+xml';
  }
  if (!contentType || !rule.mimeTypes.includes(contentType)) {
    const message = `This file type is not supported here. Allowed: ${rule.label}.`;
    throw new HttpError('unsupported_media_type', message, { fields: { file: message } });
  }

  // Storage quota: reserve the bytes first (atomic), give them back if the write fails.
  const size = bytes.byteLength;
  const limit = plan.limits.storageBytes;
  if (!(await reserveStorage(c.env.DB, org.id, size, limit))) {
    const used = (await first<{ storage_bytes: number }>(c.env.DB, 'SELECT storage_bytes FROM orgs WHERE id = ?', org.id))
      ?.storage_bytes ?? 0;
    throw planLimit(
      'storageBytes',
      `Your plan includes ${formatStorage(limit)} of file storage and ${formatStorage(used)} is in use. ` +
        'Delete codes or templates you no longer need, or upgrade to upload more.',
    );
  }

  const ext = MIME_EXTENSIONS[contentType];
  const key = `o/${org.id}/${newId()}.${ext}`;
  const originalName = (file as File).name ?? '';
  const baseName = safeFileName(originalName.replace(/\.[^.]*$/, ''), 'file');
  try {
    await c.env.FILES.put(key, bytes, {
      httpMetadata: {
        contentType,
        cacheControl: 'public, max-age=31536000, immutable',
        ...(contentType === 'application/pdf'
          ? { contentDisposition: `inline; filename="${baseName}.pdf"` }
          : {}),
      },
      customMetadata: {
        orgId: org.id,
        purpose,
        uploadedBy: user.id,
        name: baseName,
      },
    });
  } catch (err) {
    await releaseStorage(c.env.DB, org.id, size).catch(() => undefined);
    throw err;
  }

  return json<UploadResult>(
    c,
    { key, url: `${trimTrailingSlashes(c.env.API_URL)}/f/${key}`, size, contentType },
    201,
  );
});
