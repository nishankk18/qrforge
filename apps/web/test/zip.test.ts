import { renderSvg } from '@qrforge/qr';
import { DEFAULT_DESIGN, type Code } from '@qrforge/shared';
import { describe, expect, it } from 'vitest';
import { parseCsv } from '../src/app/lib/csv';
import { codesManifestCsv, svgSize, uniqueFileNames } from '../src/app/lib/zip';

describe('zip helpers', () => {
  it('names files after codes, safely and uniquely', () => {
    expect(
      uniqueFileNames(
        ['Spring menu · table cards', 'Spring menu · table cards', '', '../../etc/passwd'],
        'png',
      ),
    ).toEqual([
      'spring-menu-table-cards.png',
      'spring-menu-table-cards-2.png',
      'qr-code.png',
      'etc-passwd.png',
    ]);
  });

  it('never reuses a name that a numbered duplicate already took (no silently overwritten images)', async () => {
    // "Menu 2" slugifies to menu-2 — the same name the second "Menu" would have been numbered to.
    const files = uniqueFileNames(['Menu', 'Menu 2', 'Menu'], 'png');
    expect(files).toEqual(['menu.png', 'menu-2.png', 'menu-3.png']);
    expect(uniqueFileNames(['Menu 2', 'Menu', 'Menu', 'menu'], 'svg')).toEqual([
      'menu-2.svg',
      'menu.svg',
      'menu-3.svg',
      'menu-4.svg',
    ]);
    expect(uniqueFileNames(['Table', 'Table', 'Table 2', 'Table 2'], 'png')).toEqual([
      'table.png',
      'table-2.png',
      'table-2-2.png',
      'table-2-3.png',
    ]);

    // JSZip overwrites an entry with the same path: every code must still end up as its own file.
    const { default: JSZip } = await import('jszip');
    const zip = new JSZip();
    files.forEach((f, i) => zip.file(f, `code ${i}`));
    expect(Object.keys(zip.files)).toHaveLength(3);
    expect(await zip.file('menu-2.png')?.async('string')).toBe('code 1');
  });

  it('reads the pixel size of a rendered SVG', () => {
    const svg = renderSvg('https://q.example/Ab3dE7x', DEFAULT_DESIGN, { size: 512 });
    expect(svgSize(svg).width).toBe(512);
    expect(svgSize('<svg viewBox="0 0 300 360"></svg>')).toEqual({ width: 300, height: 360 });
  });

  it('writes a formula-safe manifest with short links', () => {
    const codes = [
      {
        name: '=HYPERLINK("http://evil")',
        type: 'url',
        mode: 'dynamic',
        shortUrl: 'https://q.example/Ab3dE7x',
        qrPayload: 'https://q.example/Ab3dE7x',
        tags: ['print', 'spring'],
      },
      {
        name: 'Guest WiFi',
        type: 'wifi',
        mode: 'static',
        shortUrl: null,
        qrPayload: 'WIFI:T:WPA;S:Cafe;P:pw;;',
        tags: [],
      },
    ] as unknown as Code[];
    const csv = codesManifestCsv(codes, ['a.png', 'b.png']);
    expect(csv.split('\r\n')[1]).toContain(`"'=HYPERLINK(""http://evil"")"`);
    const parsed = parseCsv(csv);
    expect(parsed.headers).toEqual(['file', 'name', 'type', 'mode', 'short_link', 'encoded_content', 'tags']);
    expect(parsed.rows[0]).toMatchObject({
      file: 'a.png',
      type: 'Website URL',
      short_link: 'https://q.example/Ab3dE7x',
      tags: 'print; spring',
    });
    expect(parsed.rows[1]).toMatchObject({
      name: 'Guest WiFi',
      short_link: '',
      encoded_content: 'WIFI:T:WPA;S:Cafe;P:pw;;',
    });
  });
});
