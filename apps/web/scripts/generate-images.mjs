#!/usr/bin/env node
/**
 * Generates the raster images in apps/web/public from SVG (run again after a brand change):
 *   og.png (1200×630 social card), icon-192.png, icon-512.png, icon-maskable-512.png, apple-touch-icon.png (180×180),
 *   favicon.ico (16×16 + 32×32 PNG entries rendered from public/favicon.svg, for browsers and tools that only
 *   request /favicon.ico)
 *
 *   node apps/web/scripts/generate-images.mjs            # everything
 *   node apps/web/scripts/generate-images.mjs favicon    # only favicon.ico (+ apple-touch-icon.png)
 *
 * The generated files are committed (the web build does not run this script).
 * Uses @resvg/resvg-js and qrcode-generator (already installed for packages/qr) and the system fonts, so no network
 * access is needed. The brand name, tagline and domain are read from packages/shared/src/brand.ts.
 */
import { Resvg } from '@resvg/resvg-js';
import qrcode from 'qrcode-generator';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(here, '../public');
const brandFile = path.resolve(here, '../../../packages/shared/src/brand.ts');

/** Reads `key: '…'` from brand.ts (kept deliberately simple: the file is a flat object of string literals). */
function brandValue(key, fallback) {
  const src = fs.readFileSync(brandFile, 'utf8');
  const m = new RegExp(`\\b${key}:\\s*'([^']*)'`).exec(src);
  return m ? m[1] : fallback;
}

const BRAND = {
  name: brandValue('name', 'QRForge'),
  tagline: brandValue('tagline', 'Dynamic QR codes you can change after printing.'),
  siteUrl: brandValue('siteUrl', 'https://qrforge.example'),
};

const C = {
  paper: '#F5F3EC',
  ink: '#17171B',
  white: '#FFFFFF',
  accent: '#1F6F50',
  amber: '#F2B544',
  body: '#45443F',
  muted: '#5B5A57',
  line: '#C9C4B6',
};
const DISPLAY = "'Bricolage Grotesque', 'Segoe UI', 'Helvetica Neue', Arial, sans-serif";
const MONO = "'IBM Plex Mono', Consolas, 'Courier New', monospace";

const esc = (s) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Real, scannable QR code as SVG shapes: rounded dots, rounded green eyes. */
function qrShapes(data, x, y, size) {
  const qr = qrcode(0, 'M');
  qr.addData(data, 'Byte');
  qr.make();
  const n = qr.getModuleCount();
  const margin = 2;
  const unit = size / (n + margin * 2);
  const inEye = (r, c) =>
    [
      [0, 0],
      [0, n - 7],
      [n - 7, 0],
    ].some(([er, ec]) => r >= er && r < er + 7 && c >= ec && c < ec + 7);
  let out = `<rect x="${x}" y="${y}" width="${size}" height="${size}" rx="${size * 0.04}" fill="${C.white}"/>`;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (!qr.isDark(r, c) || inEye(r, c)) continue;
      const px = x + (c + margin) * unit;
      const py = y + (r + margin) * unit;
      out += `<rect x="${px.toFixed(2)}" y="${py.toFixed(2)}" width="${unit.toFixed(2)}" height="${unit.toFixed(2)}" rx="${(unit * 0.3).toFixed(2)}" fill="${C.ink}"/>`;
    }
  }
  for (const [er, ec] of [
    [0, 0],
    [0, n - 7],
    [n - 7, 0],
  ]) {
    const ex = x + (ec + margin) * unit;
    const ey = y + (er + margin) * unit;
    out += `<rect x="${(ex + unit / 2).toFixed(2)}" y="${(ey + unit / 2).toFixed(2)}" width="${(unit * 6).toFixed(2)}" height="${(unit * 6).toFixed(2)}" rx="${(unit * 1.6).toFixed(2)}" fill="none" stroke="${C.accent}" stroke-width="${unit.toFixed(2)}"/>`;
    out += `<rect x="${(ex + unit * 2).toFixed(2)}" y="${(ey + unit * 2).toFixed(2)}" width="${(unit * 3).toFixed(2)}" height="${(unit * 3).toFixed(2)}" rx="${(unit * 0.8).toFixed(2)}" fill="${C.accent}"/>`;
  }
  return out;
}

/** Brand mark (three squares + two dots) on a transparent ground. */
function mark(x, y, s, stroke, dots) {
  const k = s / 32;
  const sw = 2.4 * k;
  const sq = (sx, sy) =>
    `<rect x="${x + sx * k}" y="${y + sy * k}" width="${8 * k}" height="${8 * k}" fill="none" stroke="${stroke}" stroke-width="${sw}"/>`;
  return (
    sq(6, 6) +
    sq(18, 6) +
    sq(6, 18) +
    `<rect x="${x + 18 * k}" y="${y + 18 * k}" width="${3.5 * k}" height="${3.5 * k}" fill="${dots}"/>` +
    `<rect x="${x + 22.5 * k}" y="${y + 22.5 * k}" width="${3.5 * k}" height="${3.5 * k}" fill="${dots}"/>`
  );
}

/** Greedy word wrap into lines of at most `max` characters (a long single word keeps its own line). */
function wrapWords(text, max) {
  const lines = [];
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const last = lines[lines.length - 1];
    if (last !== undefined && `${last} ${word}`.length <= max) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines;
}

/**
 * Social card. The headline IS the brand tagline (BaseLayout's og:image:alt is "<name>: <tagline>", so the alt text
 * describes what the card shows), wrapped to the left column; the last line always sits at y=410.
 */
function ogSvg() {
  const host = new URL(BRAND.siteUrl).host;
  const headline = wrapWords(BRAND.tagline, 17);
  const firstY = 410 - (headline.length - 1) * 80;
  const tspans = headline
    .map((line, i) => `<tspan x="72" y="${firstY + i * 80}">${esc(line)}</tspan>`)
    .join('\n    ');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="${C.paper}"/>
  ${mark(72, 64, 56, C.ink, C.accent)}
  <text x="140" y="104" font-family="${DISPLAY}" font-weight="700" font-size="36" fill="${C.ink}">${esc(BRAND.name)}</text>
  <text font-family="${DISPLAY}" font-weight="700" font-size="68" fill="${C.ink}" letter-spacing="-1.2">
    ${tspans}
  </text>
  <text x="72" y="482" font-family="${DISPLAY}" font-size="28" fill="${C.body}">Design, print and track QR codes.</text>
  <text x="72" y="566" font-family="${MONO}" font-size="22" fill="${C.muted}" letter-spacing="1">${esc(host.toUpperCase())}</text>
  <rect x="770" y="75" width="360" height="440" rx="28" fill="${C.ink}"/>
  ${qrShapes(BRAND.siteUrl + '/', 798, 103, 304)}
  <text x="950" y="470" text-anchor="middle" font-family="${DISPLAY}" font-weight="700" font-size="30" letter-spacing="3" fill="${C.white}">SCAN ME</text>
</svg>`;
}

function iconSvg(size, { maskable = false } = {}) {
  // maskable icons need their content inside the central 80 % safe zone
  const pad = maskable ? size * 0.2 : 0;
  const radius = maskable ? 0 : size * 0.22;
  const inner = size - pad * 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <rect width="${size}" height="${size}" rx="${radius}" fill="${C.ink}"/>
  ${mark(pad, pad, inner, C.white, C.amber)}
</svg>`;
}

function writePng(name, svg, width) {
  const png = new Resvg(svg, {
    fitTo: { mode: 'width', value: width },
    font: { loadSystemFonts: true, defaultFontFamily: 'Arial' },
  })
    .render()
    .asPng();
  fs.writeFileSync(path.join(publicDir, name), png);
  console.log(`wrote public/${name} (${(png.length / 1024).toFixed(1)} KB)`);
}

function renderPng(svg, width) {
  return new Resvg(svg, {
    fitTo: { mode: 'width', value: width },
    font: { loadSystemFonts: true, defaultFontFamily: 'Arial' },
  })
    .render()
    .asPng();
}

/**
 * ICO container with PNG-compressed entries (supported by every browser and by Windows since Vista):
 * ICONDIR (6 bytes) + one 16-byte ICONDIRENTRY per image + the PNG files.
 */
export function buildIco(pngs) {
  const header = Buffer.alloc(6 + 16 * pngs.length);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type 1 = icon
  header.writeUInt16LE(pngs.length, 4);
  let offset = header.length;
  pngs.forEach(({ size, data }, i) => {
    const e = 6 + 16 * i;
    header.writeUInt8(size >= 256 ? 0 : size, e); // width (0 = 256)
    header.writeUInt8(size >= 256 ? 0 : size, e + 1); // height
    header.writeUInt8(0, e + 2); // palette colours
    header.writeUInt8(0, e + 3); // reserved
    header.writeUInt16LE(1, e + 4); // colour planes
    header.writeUInt16LE(32, e + 6); // bits per pixel
    header.writeUInt32LE(data.length, e + 8);
    header.writeUInt32LE(offset, e + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...pngs.map((p) => p.data)]);
}

function writeFavicon() {
  const svg = fs.readFileSync(path.join(publicDir, 'favicon.svg'), 'utf8');
  const ico = buildIco([16, 32].map((size) => ({ size, data: renderPng(svg, size) })));
  fs.writeFileSync(path.join(publicDir, 'favicon.ico'), ico);
  console.log(`wrote public/favicon.ico (16×16 + 32×32, ${(ico.length / 1024).toFixed(1)} KB)`);
}

const only = process.argv[2];
if (only !== 'favicon') {
  writePng('og.png', ogSvg(), 1200);
  writePng('icon-192.png', iconSvg(192), 192);
  writePng('icon-512.png', iconSvg(512), 512);
  writePng('icon-maskable-512.png', iconSvg(512, { maskable: true }), 512);
}
writePng('apple-touch-icon.png', iconSvg(180, { maskable: true }), 180);
writeFavicon();
