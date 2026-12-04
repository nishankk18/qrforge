import { DEFAULT_DESIGN, SOCIAL_NETWORKS, modeProblem } from '@qrforge/shared';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ALL_BULK_COLUMNS,
  BASE_COLUMNS,
  BULK_TYPE_IDS,
  BULK_TYPE_SPECS,
  MODE_COLUMN_HINT,
  SOCIAL_NETWORK_DOMAINS,
  autoMapColumns,
  buildBulkRow,
  buildBulkRows,
  buildTemplateCsv,
  chunk,
  csvCell,
  normalizeHeader,
  parseCsv,
  resolveMode,
  resolveType,
  setPath,
  toCsv,
  unguardCell,
  type BulkColumnSpec,
  type BulkDefaults,
} from '../src/app/lib/csv';

const defaults: BulkDefaults = {
  type: 'url',
  mode: 'auto',
  design: DEFAULT_DESIGN,
  timeZone: 'Europe/Lisbon',
};

function rowsFrom(csv: string, d: BulkDefaults = defaults) {
  const parsed = parseCsv(csv);
  const mapping = autoMapColumns(parsed.headers);
  return buildBulkRows(parsed.rows, mapping, d);
}

describe('csv writer (formula-injection guard)', () => {
  it('prefixes cells that spreadsheets would run as formulas', () => {
    expect(csvCell('=HYPERLINK("http://evil","x")')).toBe(`"'=HYPERLINK(""http://evil"",""x"")"`);
    expect(csvCell('+1 555 0100')).toBe("'+1 555 0100");
    expect(csvCell('-2+3')).toBe("'-2+3");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell('\t=1')).toBe("'\t=1");
    expect(csvCell('\r=1')).toBe(`"'\r=1"`);
  });

  it('leaves normal text and real numbers alone', () => {
    expect(csvCell('Spring menu')).toBe('Spring menu');
    expect(csvCell(-9.1393)).toBe('-9.1393');
    expect(csvCell(42)).toBe('42');
    expect(csvCell(true)).toBe('true');
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
    expect(csvCell(Number.NaN)).toBe('');
  });

  it('quotes commas, quotes, newlines and edge spaces (RFC 4180)', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('line1\nline2')).toBe('"line1\nline2"');
    expect(csvCell(' padded')).toBe('" padded"');
  });

  it('builds CRLF rows and round-trips through the parser', () => {
    const csv = toCsv([
      ['name', 'url', 'note'],
      ['Menu, main', 'https://example.com', '=cmd|/C calc'],
    ]);
    expect(csv).toBe(`name,url,note\r\n"Menu, main",https://example.com,'=cmd|/C calc\r\n`);
    const parsed = parseCsv(csv);
    expect(parsed.headers).toEqual(['name', 'url', 'note']);
    // the guard is removed again on import
    expect(parsed.rows[0]).toEqual({ name: 'Menu, main', url: 'https://example.com', note: '=cmd|/C calc' });
  });

  it('unguardCell only strips an apostrophe that precedes a formula character', () => {
    expect(unguardCell("'=1+1")).toBe('=1+1');
    expect(unguardCell("'+351 912")).toBe('+351 912');
    expect(unguardCell("'quoted'")).toBe("'quoted'");
    expect(unguardCell("it's")).toBe("it's");
  });
});

describe('template', () => {
  it('defaults to the base columns with one Website URL example', () => {
    const parsed = parseCsv(buildTemplateCsv());
    expect(parsed.headers).toEqual(['name', 'type', 'mode', 'url', 'folder', 'tags']);
    expect(parsed.rows).toHaveLength(1);
    // Website URL codes have one mode (dynamic), so the example leaves the mode empty
    expect(parsed.rows[0]).toMatchObject({ type: 'url', mode: '', url: 'https://example.com/menu' });
    expect(rowsFrom(buildTemplateCsv())[0].input).toMatchObject({ type: 'url', mode: 'dynamic' });
  });

  it('only fills in the example mode for types that offer a choice', () => {
    const parsed = parseCsv(buildTemplateCsv(['url', 'wifi', 'vcard', 'event', 'text', 'phone']));
    const modes = Object.fromEntries(parsed.rows.map((r) => [r.type, r.mode]));
    expect(modes).toEqual({
      url: '',
      wifi: '',
      vcard: 'dynamic',
      event: 'dynamic',
      text: 'static',
      phone: '',
    });
  });

  it('adds type columns and an example row per type, and every example validates', () => {
    const csv = buildTemplateCsv([...BULK_TYPE_IDS]);
    const parsed = parseCsv(csv);
    expect(parsed.headers).toEqual([...ALL_BULK_COLUMNS]);
    expect(parsed.rows).toHaveLength(BULK_TYPE_IDS.length);
    const rows = buildBulkRows(parsed.rows, autoMapColumns(parsed.headers), defaults);
    for (const r of rows) {
      expect(r.errors, `${r.type}: ${JSON.stringify(r.errors)}`).toEqual([]);
      expect(r.input).not.toBeNull();
    }
  });

  it('guards phone numbers in the template and restores them on import', () => {
    const csv = buildTemplateCsv(['phone']);
    expect(csv).toContain("'+1 555 0100");
    const rows = rowsFrom(csv);
    expect(rows[0].input?.content).toEqual({ number: '+1 555 0100' });
  });
});

describe('column mapping', () => {
  it('normalises header spellings', () => {
    expect(normalizeHeader('First Name')).toBe('firstname');
    expect(normalizeHeader('first_name')).toBe('firstname');
    expect(normalizeHeader('firstName')).toBe('firstname');
  });

  it('maps exact names first, then aliases, never one header twice', () => {
    const m = autoMapColumns(['Code name', 'Destination', 'Folder', 'Labels', 'Company', 'URL']);
    expect(m.name).toBe('Code name');
    // "URL" is an exact match, so the alias "Destination" does not steal it
    expect(m.url).toBe('URL');
    expect(m.folder).toBe('Folder');
    expect(m.tags).toBe('Labels');
    expect(m.org).toBe('Company');
    expect(m.type).toBeNull();
  });

  it('resolves type ids, labels and aliases', () => {
    expect(resolveType('url')).toBe('url');
    expect(resolveType('Website URL')).toBe('url');
    expect(resolveType('Wi-Fi')).toBe('wifi');
    expect(resolveType('vCard')).toBe('vcard');
    expect(resolveType('Link list')).toBe('links');
    expect(resolveType('business card')).toBe('vcard');
    expect(resolveType('banana')).toBeNull();
    expect(resolveMode('Dynamic')).toBe('dynamic');
    expect(resolveMode('')).toBeNull();
    expect(resolveMode('maybe')).toBeUndefined();
  });
});

describe('row validation', () => {
  it('builds a valid Website URL row with folder and tags', () => {
    const [row] = rowsFrom(
      'name,url,folder,tags\nSpring menu,example.com/menu,Menus,"print; spring, 2026"\n',
    );
    expect(row.errors).toEqual([]);
    expect(row.line).toBe(2);
    expect(row.folder).toBe('Menus');
    expect(row.tags).toEqual(['print', 'spring', '2026']);
    expect(row.input).toMatchObject({
      name: 'Spring menu',
      type: 'url',
      mode: 'dynamic',
      content: { url: 'example.com/menu' },
      tags: ['print', 'spring', '2026'],
    });
    expect(row.destination).toBe('example.com/menu');
  });

  it('reports schema errors against the user’s own column names', () => {
    const [row] = rowsFrom('Name,Link\nBad link,javascript:alert(1)\n');
    expect(row.input).toBeNull();
    expect(row.errors).toHaveLength(1);
    expect(row.errors[0].column).toBe('Link');
    expect(row.errors[0].message).toMatch(/valid web address/i);
  });

  it('requires a name', () => {
    const [row] = rowsFrom('name,url\n,https://example.com\n');
    expect(row.input).toBeNull();
    expect(row.errors).toEqual([{ column: 'name', message: 'Add a name.' }]);
  });

  it('rejects unknown types and types that need uploads', () => {
    const rows = rowsFrom('name,type,url\nA,banana,https://a.example\nB,pdf,https://b.example\n');
    expect(rows[0].errors[0].message).toMatch(/not a QR type/);
    expect(rows[1].errors[0].message).toMatch(/one by one/);
    expect(rows.every((r) => r.input === null)).toBe(true);
  });

  it('rejects an explicit mode the type does not support but adapts an implicit default', () => {
    const explicit = rowsFrom('name,type,mode,ssid,password\nGuest,wifi,dynamic,Cafe,secret1\n')[0];
    expect(explicit.input).toBeNull();
    expect(explicit.errors[0]).toMatchObject({ column: 'mode' });

    const implicit = rowsFrom('name,type,ssid,password\nGuest,wifi,Cafe,secret1\n', {
      ...defaults,
      mode: 'dynamic',
    })[0];
    expect(implicit.errors).toEqual([]);
    expect(implicit.mode).toBe('static');
  });

  it('rejects static for link types (dynamic-only since 2026-09-27) with the message the API sends', () => {
    const rows = rowsFrom(
      'name,type,mode,url,to,number,address\n' +
        'Site,url,static,https://example.com,,,\n' +
        'Mail,email,s,,hello@example.com,,\n' +
        'Call,phone,static,,,+1 555 0100,\n' +
        'Text us,sms,static,,,+1 555 0100,\n' +
        'Chat,whatsapp,static,,,+1 555 0100,\n' +
        'Shop,location,static,,,,1 Main Street\n' +
        'Site 2,url,dynamic,https://example.com,,,\n',
    );
    for (const r of rows.slice(0, 6)) {
      expect(r.input, r.name).toBeNull();
      // one message, even though the shared create schema reports the same problem again
      expect(r.errors, r.name).toEqual([{ column: 'mode', message: modeProblem(r.type!, 'static') }]);
      expect(r.errors[0].message).toMatch(/can no longer be created/);
    }
    expect(rows[0].errors[0].message).toContain('Static Website URL codes');
    expect(rows[6].errors).toEqual([]);
    expect(rows[6].input).toMatchObject({ type: 'url', mode: 'dynamic' });
  });

  it('accepts either mode for vCard, event and text, and only static for WiFi', () => {
    const rows = rowsFrom(
      'name,type,mode,text,ssid,password\n' +
        'A,text,static,Hello,,\n' +
        'B,text,dynamic,Hello,,\n' +
        'C,wifi,static,,Cafe,secret12\n' +
        'D,wifi,dynamic,,Cafe,secret12\n',
    );
    expect(rows.map((r) => r.mode)).toEqual(['static', 'dynamic', 'static', 'dynamic']);
    expect(rows.slice(0, 3).map((r) => r.errors)).toEqual([[], [], []]);
    expect(rows[3].input).toBeNull();
    expect(rows[3].errors).toEqual([{ column: 'mode', message: modeProblem('wifi', 'dynamic') }]);
  });

  it('applies a static default only where static is possible (link types stay dynamic)', () => {
    const rows = rowsFrom(
      'name,type,url,text,number\nSite,url,https://example.com,,\nNote,text,,Hi,\nCall,phone,,,+1 555 0100\n',
      {
        ...defaults,
        mode: 'static',
      },
    );
    expect(rows.map((r) => r.errors)).toEqual([[], [], []]);
    expect(rows.map((r) => r.input?.mode)).toEqual(['dynamic', 'static', 'dynamic']);
  });

  it('explains the mode column with the types that offer a choice', () => {
    expect(MODE_COLUMN_HINT).toBe(
      'Only for vCard, event and text codes: dynamic (editable, tracked) or static. Empty = the type’s usual mode. Other types have only one mode, so leave it empty.',
    );
    expect(BASE_COLUMNS.find((c) => c.column === 'mode')?.hint).toBe(MODE_COLUMN_HINT);
  });

  it('parses WiFi encryption and booleans', () => {
    const [ok, bad] = rowsFrom(
      'name,type,ssid,password,encryption,hidden\nA,wifi,Cafe,pw123456,wpa2,yes\nB,wifi,Cafe,,open,maybe\n',
    );
    expect(ok.input?.content).toEqual({
      ssid: 'Cafe',
      password: 'pw123456',
      encryption: 'WPA',
      hidden: true,
    });
    expect(bad.errors.map((e) => e.column)).toEqual(['hidden']);
  });

  it('maps nested vCard fields and reports nested errors on the right column', () => {
    const [good, bad] = rowsFrom(
      'name,type,first_name,phone,email,city\n' +
        'Ana,vcard,Ana,"Mobile | +1 555 0100; +1 555 0101",ana@example.com,Lisbon\n' +
        'Bo,vcard,Bo,+1 555 0100,not-an-email,\n',
    );
    expect(good.errors).toEqual([]);
    expect(good.input?.content).toMatchObject({
      firstName: 'Ana',
      phones: [{ label: 'Mobile', number: '+1 555 0100' }, { number: '+1 555 0101' }],
      emails: [{ email: 'ana@example.com' }],
      address: { city: 'Lisbon' },
    });
    expect(bad.errors).toEqual([{ column: 'email', message: 'Enter a valid email address' }]);
  });

  it('parses link lists and social profiles', () => {
    const [links, social] = rowsFrom(
      'name,type,title,links,profiles\n' +
        'L,links,Our links,"Menu | https://example.com/menu; https://example.com/book",\n' +
        'S,social,Follow,,"Twitter | https://twitter.com/ex; https://instagram.com/ex"\n',
    );
    expect(links.errors).toEqual([]);
    expect(links.input?.content).toMatchObject({
      links: [
        { label: 'Menu', url: 'https://example.com/menu' },
        { label: 'example.com', url: 'https://example.com/book' },
      ],
    });
    expect(social.errors).toEqual([]);
    expect(social.input?.content).toMatchObject({
      profiles: [
        { network: 'x', url: 'https://twitter.com/ex' },
        { network: 'instagram', url: 'https://instagram.com/ex' },
      ],
    });
  });

  it('fills the event time zone from the browser and validates the end', () => {
    const [ok, bad] = rowsFrom(
      'name,type,title,start,end\nParty,event,Party,2026-07-18T18:00,2026-07-18T23:00\nOops,event,Oops,2026-07-18T18:00,2026-07-17T10:00\n',
    );
    expect(ok.input?.content).toMatchObject({ tz: 'Europe/Lisbon' });
    expect(bad.errors).toEqual([{ column: 'end', message: 'The end must be after the start' }]);
  });

  it('checks numbers for coordinates', () => {
    const [ok, bad] = rowsFrom('name,type,lat,lng\nA,location,38.72,-9.14\nB,location,north,-9\n');
    expect(ok.input?.content).toEqual({ lat: 38.72, lng: -9.14 });
    expect(bad.errors[0]).toEqual({ column: 'lat', message: 'Use a number, like 38.72.' });
  });

  it('reports a missing required column value through the shared schema', () => {
    const [row] = rowsFrom('name,type,to\nMail us,email,\n');
    expect(row.input).toBeNull();
    expect(row.errors[0].column).toBe('to');
  });

  it('works with a manual mapping and ignores unmapped columns', () => {
    const mapping = { name: 'Label', url: 'Where', tags: null };
    const row = buildBulkRow(
      { Label: 'X', Where: 'https://x.example', Tags: 'ignored' },
      0,
      mapping,
      defaults,
    );
    expect(row.errors).toEqual([]);
    expect(row.tags).toEqual([]);
  });
});

describe('social profile network guess (unlabelled URLs)', () => {
  /** Networks guessed for the profile URLs of one social row. */
  function networksOf(urls: readonly string[]): string[] {
    const [row] = rowsFrom(`name,type,title,profiles\nS,social,Follow,"${urls.join('; ')}"\n`);
    expect(row.errors).toEqual([]);
    return (row.input?.content as { profiles: { network: string }[] }).profiles.map((p) => p.network);
  }

  it('matches a network’s own domains and their subdomains', () => {
    expect(
      networksOf([
        'https://instagram.com/ex',
        'https://www.instagram.com/ex',
        'https://twitter.com/ex',
        'https://mobile.twitter.com/ex',
        'https://x.com/ex',
        'https://youtu.be/dQw4w9WgXcQ',
        'https://m.facebook.com/ex',
        'https://wa.me/15550100',
        'https://open.spotify.com/artist/1',
      ]),
    ).toEqual(['instagram', 'instagram', 'x', 'x', 'x', 'youtube', 'facebook', 'whatsapp', 'spotify']);
  });

  it('never matches a network by substring', () => {
    expect(
      networksOf([
        'https://instagram.evil.com/ex',
        'https://evilinstagram.com/ex',
        'https://instagram.com.evil.com/ex',
        'https://box.com/ex',
        'https://nottwitter.com/ex',
      ]),
    ).toEqual(['website', 'website', 'website', 'website', 'website']);
    // with a label we do not know, an unknown host is "other"
    const [row] = rowsFrom(
      'name,type,title,profiles\nS,social,Follow,"Mastodon | https://instagram.evil.com/ex"\n',
    );
    expect(row.input?.content).toMatchObject({ profiles: [{ network: 'other' }] });
  });

  it('lists domains for every network except website and other, and each one is recognised', () => {
    for (const id of SOCIAL_NETWORKS) {
      const domains = SOCIAL_NETWORK_DOMAINS[id];
      if (id === 'website' || id === 'other') {
        expect(domains).toEqual([]);
        continue;
      }
      expect(domains.length).toBeGreaterThan(0);
      for (const d of domains) {
        expect(networksOf([`https://${d}/ex`, `https://www.${d}/ex`])).toEqual([id, id]);
      }
    }
  });
});

describe('content paths cannot reach Object.prototype', () => {
  // Safety net: a failing test must not leave the prototype polluted for the tests after it.
  afterEach(() => {
    delete (Object.prototype as Record<string, unknown>).polluted;
  });

  it('setPath ignores paths with a __proto__, constructor or prototype segment', () => {
    for (const path of [
      '__proto__.polluted',
      'constructor.prototype.polluted',
      'prototype.polluted',
      'address.__proto__.polluted',
      'address.constructor.prototype.polluted',
      '__proto__',
    ]) {
      const target: Record<string, unknown> = {};
      setPath(target, path, 'yes');
      expect(target).toEqual({});
      expect(Object.getPrototypeOf(target)).toBe(Object.prototype);
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    }
  });

  it('setPath still writes ordinary nested paths', () => {
    const target: Record<string, unknown> = { address: { city: 'Lisbon' } };
    setPath(target, 'address.street', '1 Main St');
    setPath(target, 'firstName', 'Ana');
    setPath(target, 'a.b.c', 1);
    expect(target).toEqual({
      address: { city: 'Lisbon', street: '1 Main St' },
      firstName: 'Ana',
      a: { b: { c: 1 } },
    });
  });

  it('a bulk column mapped to __proto__.polluted leaves Object.prototype alone', () => {
    const columns: BulkColumnSpec[] = BULK_TYPE_SPECS.url.columns;
    columns.push({ column: 'evil', path: '__proto__.polluted', kind: 'text', hint: 'test only' });
    try {
      const row = buildBulkRow(
        { name: 'X', url: 'https://x.example', evil: 'yes' },
        0,
        { name: 'name', url: 'url', evil: 'evil' },
        defaults,
      );
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
      expect(row.errors).toEqual([]);
      expect(row.input?.content).toEqual({ url: 'https://x.example' });
    } finally {
      columns.pop();
    }
  });
});

describe('parser', () => {
  it('strips a BOM, trims cells and skips empty lines', () => {
    const parsed = parseCsv('﻿name , url\n  A  , https://a.example \n\n,\n');
    expect(parsed.headers).toEqual(['name', 'url']);
    expect(parsed.rows).toEqual([{ name: 'A', url: 'https://a.example' }]);
  });

  it('caps very large files and reports how many rows were dropped', () => {
    const csv =
      'name,url\n' + Array.from({ length: 12 }, (_, i) => `n${i},https://e.example/${i}`).join('\n');
    const parsed = parseCsv(csv, 10);
    expect(parsed.rows).toHaveLength(10);
    expect(parsed.truncated).toBe(2);
  });

  it('reports ragged rows in plain words', () => {
    const parsed = parseCsv('name,url\nA,https://a.example,extra\n');
    expect(parsed.errors[0]).toMatch(/different number of columns/);
  });
});

describe('chunk', () => {
  it('splits into plan-sized requests', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunk([], 100)).toEqual([]);
    expect(chunk([1, 2], 0)).toEqual([[1, 2]]);
  });
});
