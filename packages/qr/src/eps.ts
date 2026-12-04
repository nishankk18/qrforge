/**
 * EPS writer: the same scene as the SVG, as vector PostScript (EPSF-3.0, LanguageLevel 2, 7-bit clean).
 *
 * - The page is flipped once (`0 H translate 1 -1 scale`) so all geometry uses the SVG's y-down coordinates.
 * - Gradients become the solid foreground colour; the logo is omitted (noted in a comment) — EPS consumers are
 *   print/layout tools where the logo is best placed as its own vector asset.
 * - Captions use Helvetica-Bold re-encoded to ISO Latin-1 (other characters print as "?").
 */
import { BRAND } from '@qrforge/shared/brand';
import type { Design } from '@qrforge/shared/design';
import { hexToRgb01 } from './color';
import { attrNum, num, toPsPath, type Seg } from './path';
import { type Paint, type Scene, buildScene } from './scene';
import { resolveSize } from './svg';
import { toPsString } from './text';

/** Default EPS width: 288 pt = 4 in. */
export const DEFAULT_EPS_SIZE = 288;

export interface RenderEpsOptions {
  /** Output width in PostScript points (default 288 = 4 in). Frames add height. */
  sizePt?: number;
}

/** Subpaths per fill for splittable paths — keeps paths well under old RIP point limits. */
const SUBPATHS_PER_FILL = 64;

function rgb(hex: string): string {
  return `${hexToRgb01(hex)
    .map((v) => attrNum(v, 4))
    .join(' ')} rgb`;
}

/** Splits segments into chunks of whole subpaths. */
function chunkSubpaths(segs: readonly Seg[], perChunk: number): Seg[][] {
  const chunks: Seg[][] = [];
  let cur: Seg[] = [];
  let count = 0;
  for (const s of segs) {
    if (s.t === 'M' && count === perChunk) {
      chunks.push(cur);
      cur = [];
      count = 0;
    }
    if (s.t === 'M') count++;
    cur.push(s);
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}

function sceneToEps(scene: Scene): string {
  const d = scene.design;
  const W = scene.width;
  const H = scene.height;
  const solidOf = (p: Paint) => (p.type === 'solid' ? p.color : d.fg);
  const hasText = scene.items.some((i) => i.kind === 'text');

  const out: string[] = [
    '%!PS-Adobe-3.0 EPSF-3.0',
    `%%BoundingBox: 0 0 ${Math.ceil(W)} ${Math.ceil(H)}`,
    `%%HiResBoundingBox: 0 0 ${attrNum(W)} ${attrNum(H)}`,
    `%%Creator: ${BRAND.name.replace(/[^\x20-\x7E]/g, '?')}`,
    '%%Title: QR code',
    '%%LanguageLevel: 2',
    '%%DocumentData: Clean7Bit',
  ];
  if (hasText) out.push('%%DocumentNeededResources: font Helvetica-Bold');
  out.push('%%EndComments');
  if (scene.logoBox) {
    const b = scene.logoBox;
    out.push(
      '% Note: the logo is not included in EPS exports (vector only). Place it in your layout tool:',
      `% centred, ${attrNum(b.size)} x ${attrNum(b.size)} pt, top-left at (${attrNum(b.x)}, ${attrNum(b.y)}) from the top-left corner.`,
    );
  }
  if (d.gradient) out.push('% Note: the gradient is approximated by the solid foreground colour.');

  out.push(
    '%%BeginProlog',
    '/QFDict 16 dict def',
    'QFDict begin',
    '/m {moveto} bind def',
    '/l {lineto} bind def',
    '/a {arc} bind def',
    '/an {arcn} bind def',
    '/z {closepath} bind def',
    '/f {fill} bind def',
    '/ef {eofill} bind def',
    '/rgb {setrgbcolor} bind def',
    'end',
  );
  if (hasText) {
    // Helvetica-Bold with ISO Latin-1 encoding so accented Latin letters print correctly.
    out.push(
      '/Helvetica-Bold findfont dup length dict begin',
      '  {1 index /FID ne {def} {pop pop} ifelse} forall',
      '  /Encoding ISOLatin1Encoding def',
      '  currentdict',
      'end',
      '/QF-Bold exch definefont pop',
    );
  }
  out.push('%%EndProlog', 'QFDict begin', 'gsave', `0 ${attrNum(H)} translate 1 -1 scale`);

  const { x: mx, y: my, unit } = scene.modules;
  let inModules = false;
  const enterModules = (on: boolean) => {
    if (on === inModules) return;
    if (on) out.push('gsave', `${num(mx)} ${num(my)} translate ${attrNum(unit, 6)} dup scale`);
    else out.push('grestore');
    inModules = on;
  };

  for (const item of scene.items) {
    switch (item.kind) {
      case 'fill': {
        enterModules(item.space === 'modules');
        out.push(rgb(solidOf(item.paint)));
        const op = item.evenOdd ? 'ef' : 'f';
        const chunks = item.splittable ? chunkSubpaths(item.segs, SUBPATHS_PER_FILL) : [item.segs];
        for (const chunk of chunks) out.push(toPsPath(chunk), op);
        break;
      }
      case 'stroke':
        enterModules(false);
        out.push(rgb(item.color), `${num(item.width)} setlinewidth`, toPsPath(item.segs), 'stroke');
        break;
      case 'text': {
        enterModules(false);
        const { literal, length } = toPsString(item.text);
        const extra = item.letterSpacing * Math.max(0, length - 1);
        // Un-flip at the baseline so glyphs are upright, then centre using the real string width.
        out.push(
          'gsave',
          `${num(item.x)} ${num(item.baseline)} translate 1 -1 scale`,
          `/QF-Bold findfont ${num(item.fontSize)} scalefont setfont`,
          rgb(item.color),
          `${literal} dup stringwidth pop ${num(extra)} add 2 div neg 0 moveto ${num(item.letterSpacing)} 0 3 -1 roll ashow`,
          'grestore',
        );
        break;
      }
      case 'image':
        // Omitted on purpose (see the note in the header).
        break;
    }
  }
  enterModules(false);
  out.push('grestore', 'end', 'showpage', '%%Trailer', '%%EOF', '');
  return out.join('\n');
}

/**
 * Vector EPS with the same shapes as `renderSvg` (dot styles, eyes, frames and caption). Logos are omitted (noted in
 * a comment); gradients are approximated by the solid `fg`. Throws `QrDataTooLongError` when the data does not fit.
 */
export function renderEps(data: string, design: Design, opts: RenderEpsOptions = {}): string {
  const scene = buildScene(data, design, { width: resolveSize(opts.sizePt, DEFAULT_EPS_SIZE) });
  return sceneToEps(scene);
}
