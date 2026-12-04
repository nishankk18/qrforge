import type { UploadResult } from '@qrforge/shared/api';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { looksLikeSvg, sniffMime, svgProblem } from '../src/routes/uploads';
import { call, createTestEnv, loginAs, resetDb, type LoginResult, type TestEnv } from './helpers';

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv();
});
afterAll(async () => {
  await env?.dispose();
});
beforeEach(async () => {
  await resetDb(env);
});

const enc = new TextEncoder();
const bytes = (...parts: (number[] | string)[]) =>
  new Uint8Array(parts.flatMap((p) => (typeof p === 'string' ? [...enc.encode(p)] : p)));
const pad = (b: Uint8Array, size = 64) => {
  const out = new Uint8Array(Math.max(size, b.length));
  out.set(b);
  return out;
};

const PNG = pad(bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], [0, 0, 0, 13], 'IHDR'));
const JPEG = pad(bytes([0xff, 0xd8, 0xff, 0xe0, 0, 16], 'JFIF'));
const WEBP = pad(bytes('RIFF', [0x24, 0, 0, 0], 'WEBPVP8 '));
const GIF = pad(bytes('GIF89a', [1, 0, 1, 0]));
const PDF = pad(bytes('%PDF-1.7\n%âãÏÓ\n1 0 obj\n'));
const MP3_ID3 = pad(bytes('ID3', [4, 0, 0, 0, 0, 0, 0]));
const MP3_FRAME = pad(bytes([0xff, 0xfb, 0x90, 0x64]));
const MP4 = pad(bytes([0, 0, 0, 0x20], 'ftypisom', [0, 0, 2, 0], 'isomiso2mp41'));
const MOV = pad(bytes([0, 0, 0, 0x14], 'ftypqt  ', [0, 0, 0, 0]));
const AAC = pad(bytes([0xff, 0xf1, 0x50, 0x80]));
const HTML = pad(bytes('<!doctype html><html><script>alert(document.cookie)</script></html>'));

const CLEAN_SVG = `<?xml version="1.0" encoding="UTF-8"?>
<!-- Generator: Adobe Illustrator -->
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 100 100" width="100" height="100">
  <defs>
    <style type="text/css"><![CDATA[ .st0{fill:#1F6F50;} .st1{fill:url(#grad);} ]]></style>
    <linearGradient id="grad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#000"/></linearGradient>
  </defs>
  <title>Cafe logo</title>
  <g class="st0" style="opacity:0.9">
    <circle cx="50" cy="50" r="40"/>
    <path d="M10 10 L90 90" stroke="#000" fill="url(#grad)"/>
    <use xlink:href="#grad"/>
    <image width="10" height="10" href="data:image/png;base64,iVBORw0KGgo="/>
    <text x="10" y="90">Café &amp; Bar</text>
  </g>
</svg>`;

const INKSCAPE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"
  xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd" xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"
  xmlns:cc="http://creativecommons.org/ns#" xmlns:dc="http://purl.org/dc/elements/1.1/" sodipodi:docname="logo.svg" viewBox="0 0 10 10">
  <sodipodi:namedview id="base" inkscape:zoom="1"/>
  <metadata><rdf:RDF><cc:Work rdf:about=""><dc:format>image/svg+xml</dc:format></cc:Work></rdf:RDF></metadata>
  <g inkscape:label="Layer 1" inkscape:groupmode="layer"><rect width="10" height="10"/></g>
</svg>`;

async function upload(
  auth: LoginResult,
  purpose: string | null,
  content: Uint8Array | string | null,
  name = 'file.bin',
  type = '',
) {
  const form = new FormData();
  if (purpose !== null) form.append('purpose', purpose);
  if (content !== null) form.append('file', new File([content], name, { type }));
  return call(env, 'POST', '/api/uploads', { cookie: auth.cookie, orgId: auth.orgId, formData: form });
}

async function errorOf(res: Response) {
  return ((await res.json()) as { error: { code: string; message: string; fields?: Record<string, string> } })
    .error;
}

describe('sniffMime', () => {
  it('recognises supported formats from their magic bytes', () => {
    expect(sniffMime(PNG)).toBe('image/png');
    expect(sniffMime(JPEG)).toBe('image/jpeg');
    expect(sniffMime(WEBP)).toBe('image/webp');
    expect(sniffMime(GIF)).toBe('image/gif');
    expect(sniffMime(PDF)).toBe('application/pdf');
    expect(sniffMime(MP3_ID3)).toBe('audio/mpeg');
    expect(sniffMime(MP3_FRAME)).toBe('audio/mpeg');
    expect(sniffMime(MP4)).toBe('video/mp4');
  });

  it('rejects everything else', () => {
    expect(sniffMime(MOV)).toBeNull();
    expect(sniffMime(AAC)).toBeNull();
    expect(sniffMime(HTML)).toBeNull();
    expect(sniffMime(new Uint8Array([]))).toBeNull();
    expect(sniffMime(bytes('RIFF', [0, 0, 0, 0], 'WAVE'))).toBeNull();
    expect(sniffMime(enc.encode(CLEAN_SVG))).toBeNull();
    expect(looksLikeSvg(enc.encode(CLEAN_SVG))).toBe(true);
    expect(looksLikeSvg(HTML)).toBe(false);
  });
});

describe('svgProblem (allowlist)', () => {
  it('accepts plain drawings, Illustrator styles and Inkscape metadata', () => {
    expect(svgProblem(CLEAN_SVG)).toBeNull();
    expect(svgProblem(INKSCAPE_SVG)).toBeNull();
    expect(svgProblem('<svg xmlns="http://www.w3.org/2000/svg"/>')).toBeNull();
  });

  it.each([
    ['script element', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'],
    [
      'svg:script',
      '<svg:svg xmlns:svg="http://www.w3.org/2000/svg"><svg:script>alert(1)</svg:script></svg:svg>',
    ],
    ['event handler', '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'],
    [
      'event handler (mixed case)',
      '<svg xmlns="http://www.w3.org/2000/svg"><rect OnClick="alert(1)"/></svg>',
    ],
    [
      'foreignObject',
      '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><div>x</div></foreignObject></svg>',
    ],
    ['link', '<svg xmlns="http://www.w3.org/2000/svg"><a href="https://evil.example"><rect/></a></svg>'],
    [
      'animate href',
      '<svg xmlns="http://www.w3.org/2000/svg"><animate attributeName="href" to="javascript:alert(1)"/></svg>',
    ],
    [
      'external use',
      '<svg xmlns="http://www.w3.org/2000/svg"><use href="https://evil.example/x.svg#a"/></svg>',
    ],
    [
      'external image',
      '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://tracker.example/p.png"/></svg>',
    ],
    [
      'svg data image',
      '<svg xmlns="http://www.w3.org/2000/svg"><image href="data:image/svg+xml;base64,PHN2Zz4="/></svg>',
    ],
    [
      'entity-encoded javascript',
      '<svg xmlns="http://www.w3.org/2000/svg"><use xlink:href="&#106;avascript:alert(1)"/></svg>',
    ],
    [
      'javascript in attribute',
      '<svg xmlns="http://www.w3.org/2000/svg"><rect fill="java\tscript:x"/></svg>',
    ],
    [
      'css import',
      '<svg xmlns="http://www.w3.org/2000/svg"><style>@import url(https://evil.example/a.css);</style></svg>',
    ],
    [
      'css external url',
      '<svg xmlns="http://www.w3.org/2000/svg"><rect style="fill:url(https://evil.example/x)"/></svg>',
    ],
    [
      'external url attribute',
      '<svg xmlns="http://www.w3.org/2000/svg"><rect filter="url(https://evil.example/f.svg#x)"/></svg>',
    ],
    [
      'doctype entities',
      '<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x "boom">]><svg xmlns="http://www.w3.org/2000/svg">&x;</svg>',
    ],
    [
      'stylesheet PI',
      '<?xml-stylesheet href="https://evil.example/x.xsl"?><svg xmlns="http://www.w3.org/2000/svg"/>',
    ],
    [
      'xhtml namespace',
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:h="http://www.w3.org/1999/xhtml"><h:img/></svg>',
    ],
    [
      'rebound metadata prefix',
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:rdf="http://www.w3.org/2000/svg"><rdf:script>alert(1)</rdf:script></svg>',
    ],
    ['html default namespace', '<svg xmlns="http://www.w3.org/1999/xhtml"><rect/></svg>'],
    [
      'xml:base',
      '<svg xmlns="http://www.w3.org/2000/svg" xml:base="https://evil.example/"><use href="#a"/></svg>',
    ],
    ['unquoted attribute', '<svg xmlns="http://www.w3.org/2000/svg" width=10/>'],
    ['not svg', '<html><body>hi</body></html>'],
    ['two roots', '<svg xmlns="http://www.w3.org/2000/svg"/><svg xmlns="http://www.w3.org/2000/svg"/>'],
    ['unclosed', '<svg xmlns="http://www.w3.org/2000/svg"><g>'],
  ])('rejects %s', (_name, svg) => {
    expect(svgProblem(svg)).not.toBeNull();
  });
});

describe('POST /api/uploads', () => {
  it('stores a logo under the org prefix with the sniffed content type', async () => {
    const auth = await loginAs(env, 'ann@example.com');
    // the browser claims JPEG, the bytes are PNG → stored as PNG
    const res = await upload(auth, 'logo', PNG, 'logo.jpg', 'image/jpeg');
    expect(res.status).toBe(201);
    const body = (await res.json()) as UploadResult;
    expect(body.key).toMatch(new RegExp(`^o/${auth.orgId}/[A-Za-z0-9_-]{21}\\.png$`));
    expect(body).toMatchObject({
      url: `http://localhost:8787/f/${body.key}`,
      size: PNG.length,
      contentType: 'image/png',
    });
    const obj = await env.FILES.get(body.key);
    expect(obj?.httpMetadata?.contentType).toBe('image/png');
    expect(obj?.customMetadata).toMatchObject({
      orgId: auth.orgId,
      purpose: 'logo',
      uploadedBy: auth.userId,
    });
    expect(new Uint8Array(await obj!.arrayBuffer())).toEqual(PNG);
  });

  it('accepts each purpose only with matching bytes', async () => {
    const auth = await loginAs(env, 'ann@example.com');
    const cases: [string, Uint8Array, number, string?][] = [
      ['image', JPEG, 201, 'image/jpeg'],
      ['image', WEBP, 201, 'image/webp'],
      ['image', GIF, 415],
      ['attachment', GIF, 201, 'image/gif'],
      ['avatar', PDF, 415],
      ['pdf', PDF, 201, 'application/pdf'],
      ['pdf', PNG, 415],
      ['audio', MP3_ID3, 201, 'audio/mpeg'],
      ['audio', MP3_FRAME, 201, 'audio/mpeg'],
      ['audio', AAC, 415],
      ['video', MP4, 201, 'video/mp4'],
      ['video', MOV, 415],
      ['logo', HTML, 415],
    ];
    for (const [purpose, data, status, type] of cases) {
      const res = await upload(auth, purpose, data, 'x', 'application/octet-stream');
      expect(res.status, `${purpose} ${type ?? ''}`).toBe(status);
      if (status === 201) expect(((await res.json()) as UploadResult).contentType).toBe(type);
      else expect((await errorOf(res)).code).toBe('unsupported_media_type');
    }
    const pdf = (await (await upload(auth, 'pdf', PDF, 'Price list 2026.pdf')).json()) as UploadResult;
    expect(pdf.key.endsWith('.pdf')).toBe(true);
    expect((await env.FILES.head(pdf.key))?.httpMetadata?.contentDisposition).toBe(
      'inline; filename="price-list-2026.pdf"',
    );
  });

  it('accepts clean SVG logos only', async () => {
    const auth = await loginAs(env, 'ann@example.com');
    let res = await upload(auth, 'logo', CLEAN_SVG, 'logo.svg', 'image/svg+xml');
    expect(res.status).toBe(201);
    const body = (await res.json()) as UploadResult;
    expect(body.contentType).toBe('image/svg+xml');
    expect(body.key.endsWith('.svg')).toBe(true);

    res = await upload(auth, 'image', CLEAN_SVG, 'logo.svg', 'image/svg+xml');
    expect(res.status).toBe(415);
    res = await upload(
      auth,
      'logo',
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>',
      'x.svg',
      'image/svg+xml',
    );
    expect(res.status).toBe(415);
    expect((await errorOf(res)).message).toMatch(/PNG/);
  });

  it('enforces size limits and required fields', async () => {
    const auth = await loginAs(env, 'ann@example.com');
    const big = new Uint8Array(5 * 1024 * 1024 + 1);
    big.set(PNG);
    let res = await upload(auth, 'logo', big, 'big.png', 'image/png');
    expect(res.status).toBe(413);
    expect((await errorOf(res)).code).toBe('payload_too_large');

    res = await upload(auth, 'logo', new Uint8Array(0), 'empty.png');
    expect(res.status).toBe(400);
    res = await upload(auth, null, PNG);
    expect((await errorOf(res)).fields).toHaveProperty('purpose');
    res = await upload(auth, 'banner', PNG);
    expect(res.status).toBe(400);
    res = await upload(auth, 'logo', null);
    expect((await errorOf(res)).fields).toHaveProperty('file');
    res = await call(env, 'POST', '/api/uploads', { cookie: auth.cookie, json: { purpose: 'logo' } });
    expect(res.status).toBe(415);
    res = await call(env, 'POST', '/api/uploads', {
      cookie: auth.cookie,
      headers: {
        'Content-Length': String(200 * 1024 * 1024),
        'Content-Type': 'multipart/form-data; boundary=x',
      },
      body: '--x--',
    });
    expect(res.status).toBe(413);
  });

  it('needs the editor role and an active plan', async () => {
    const owner = await loginAs(env, 'owner@example.com');
    const viewer = await loginAs(env, 'viewer@example.com', { orgId: owner.orgId, role: 'viewer' });
    expect((await upload(viewer, 'logo', PNG)).status).toBe(403);
    const expired = await loginAs(env, 'late@example.com', { plan: 'expired' });
    const res = await upload(expired, 'logo', PNG);
    expect(res.status).toBe(402);
    expect((await call(env, 'POST', '/api/uploads', { formData: new FormData() })).status).toBe(401);
  });
});
