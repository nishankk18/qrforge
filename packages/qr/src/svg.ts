/**
 * SVG writer: serialises a Scene into a compact, deterministic, standalone SVG document.
 */
import type { Design } from '@qrforge/shared/design';
import { attrNum, toSvgPath } from './path';
import type { ResolvedGradient } from './resolve';
import { CAPTION_FONT_FAMILY, type Paint, type Scene, type SceneItem, buildScene } from './scene';
import { escapeXml } from './text';

/** Default output width in px. */
export const DEFAULT_RENDER_SIZE = 1024;

export interface RenderSvgOptions {
  /** Output width in px (default 1024). Frames add height; the width stays fixed. */
  size?: number;
  /**
   * Logo image href (data URL or absolute URL). Overrides `design.logo.url` and is only used when the design has a
   * logo. Use a data URL when the SVG will be drawn into a canvas or converted to PDF — SVG-as-image cannot load
   * external files. Without any href the (excavated) logo area is left empty.
   */
  logoHref?: string;
}

/** Small deterministic hash (FNV-1a, 32 bit) used to build collision-free gradient ids. */
function hashId(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/**
 * Gradient definition in module space (userSpaceOnUse inside the scaled module group), spanning the code area.
 * The id is derived from the gradient itself, so several SVGs inlined in one page never pick up each other's
 * gradients (identical ids always mean identical definitions).
 */
function gradientDef(g: ResolvedGradient, n: number): { id: string; xml: string } {
  const id = `qf-g${hashId(`${g.type}|${g.from}|${g.to}|${g.rotation}|${n}`)}`;
  const stops = `<stop offset="0" stop-color="${g.from}"/><stop offset="1" stop-color="${g.to}"/>`;
  const c = n / 2;
  if (g.type === 'radial') {
    const r = c * Math.SQRT2; // reaches the corners
    return {
      id,
      xml: `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${attrNum(c)}" cy="${attrNum(c)}" r="${attrNum(r)}">${stops}</radialGradient>`,
    };
  }
  // Rotation in degrees, clockwise on screen: 0 = left → right, 90 = top → bottom. The gradient line is long enough
  // for the start and end colours to land exactly on the code's corners.
  const rad = (g.rotation * Math.PI) / 180;
  const dx = Math.cos(rad);
  const dy = Math.sin(rad);
  const half = ((Math.abs(dx) + Math.abs(dy)) * n) / 2;
  const x1 = c - dx * half;
  const y1 = c - dy * half;
  const x2 = c + dx * half;
  const y2 = c + dy * half;
  return {
    id,
    xml: `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${attrNum(x1)}" y1="${attrNum(y1)}" x2="${attrNum(x2)}" y2="${attrNum(y2)}">${stops}</linearGradient>`,
  };
}

function itemXml(item: SceneItem, fillOf: (p: Paint) => string): string {
  switch (item.kind) {
    case 'fill': {
      const attrs = [`d="${toSvgPath(item.segs)}"`, `fill="${fillOf(item.paint)}"`];
      if (item.evenOdd) attrs.push('fill-rule="evenodd"');
      if (item.crisp) attrs.push('shape-rendering="crispEdges"');
      return `<path ${attrs.join(' ')}/>`;
    }
    case 'stroke':
      return `<path d="${toSvgPath(item.segs)}" fill="none" stroke="${item.color}" stroke-width="${attrNum(item.width)}"/>`;
    case 'image':
      return `<image href="${escapeXml(item.href)}" x="${attrNum(item.x)}" y="${attrNum(item.y)}" width="${attrNum(item.size)}" height="${attrNum(item.size)}" preserveAspectRatio="xMidYMid meet"/>`;
    case 'text':
      // Renderers add letter spacing after the last glyph as well; shift by half of it to stay centred.
      return (
        `<text x="${attrNum(item.x + item.letterSpacing / 2)}" y="${attrNum(item.baseline)}" text-anchor="middle" ` +
        `font-family="${CAPTION_FONT_FAMILY}" font-size="${attrNum(item.fontSize)}" font-weight="700" ` +
        `letter-spacing="${attrNum(item.letterSpacing)}" fill="${item.color}">${escapeXml(item.text)}</text>`
      );
  }
}

/** Serialises a scene. Module-space items are wrapped in one `<g transform>` so their coordinates stay tiny. */
export function sceneToSvg(scene: Scene): string {
  const defs: string[] = [];
  const gradientIds = new Map<ResolvedGradient, string>();
  const fillOf = (p: Paint): string => {
    if (p.type === 'solid') return p.color;
    let id = gradientIds.get(p.gradient);
    if (!id) {
      const def = gradientDef(p.gradient, scene.moduleCount);
      id = def.id;
      gradientIds.set(p.gradient, id);
      defs.push(def.xml);
    }
    return `url(#${id})`;
  };

  const body: string[] = [];
  let group: string[] | null = null;
  const { x, y, unit } = scene.modules;
  const flush = () => {
    if (group && group.length) {
      body.push(`<g transform="translate(${attrNum(x)} ${attrNum(y)}) scale(${attrNum(unit, 6)})">${group.join('')}</g>`);
    }
    group = null;
  };
  for (const item of scene.items) {
    if (item.kind === 'fill' && item.space === 'modules') {
      group ??= [];
      group.push(itemXml(item, fillOf));
    } else {
      flush();
      body.push(itemXml(item, fillOf));
    }
  }
  flush();

  const w = attrNum(scene.width);
  const h = attrNum(scene.height);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
    (defs.length ? `<defs>${defs.join('')}</defs>` : '') +
    body.join('') +
    '</svg>'
  );
}

/** Output width used when the option is missing or invalid. */
export function resolveSize(size: number | undefined, fallback: number): number {
  return typeof size === 'number' && Number.isFinite(size) && size > 0 ? size : fallback;
}

/**
 * Standalone SVG for `data` rendered with `design`: frame/caption, gradient defs, styled modules and eyes, and the
 * logo `<image>` over excavated modules. Deterministic: the same input always gives the same string.
 * Throws `QrDataTooLongError` when the data does not fit into a QR code.
 */
export function renderSvg(data: string, design: Design, opts: RenderSvgOptions = {}): string {
  const scene = buildScene(data, design, {
    width: resolveSize(opts.size, DEFAULT_RENDER_SIZE),
    logoHref: opts.logoHref,
  });
  return sceneToSvg(scene);
}
