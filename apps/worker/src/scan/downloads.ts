/**
 * `/:slug/contact.vcf` (vCard 3.0) and `/:slug/event.ics` (iCalendar) bodies. The field encoding comes from the shared
 * builders (`buildVCard`, `buildICalendar` → `formatIcsDate` / `eventInstant` for time zones); this module adds
 * RFC 6350 / RFC 5545 line folding (75 octets) and the download headers.
 */
import {
  BRAND,
  buildICalendar,
  buildVCard,
  safeFileName,
  type EventContent,
  type VCardContent,
} from '@qrforge/shared';
import type { Env } from '../env';
import { fileUrl } from './html';

const encoder = new TextEncoder();

/**
 * Folds content lines longer than 75 octets: CRLF + one space, never splitting a UTF-8 character.
 * Input lines may be separated by CRLF or LF; output always uses CRLF.
 */
export function foldLines(text: string, limit = 75): string {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (encoder.encode(line).length <= limit) {
      out.push(line);
      continue;
    }
    let current = '';
    let bytes = 0;
    let max = limit; // continuation lines start with a space, so they carry one octet less of content
    const pieces: string[] = [];
    for (const ch of line) {
      const n = encoder.encode(ch).length;
      if (bytes + n > max) {
        pieces.push(current);
        current = '';
        bytes = 0;
        max = limit - 1;
      }
      current += ch;
      bytes += n;
    }
    pieces.push(current);
    out.push(pieces.join('\r\n '));
  }
  return out.join('\r\n');
}

function downloadHeaders(contentType: string, fileName: string): Record<string, string> {
  return {
    'Content-Type': contentType,
    'Content-Disposition': `attachment; filename="${fileName}"`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  };
}

/** vCard 3.0 download (photo as a URI to the public R2 file). */
export function vcardResponse(env: Pick<Env, 'API_URL'>, content: VCardContent): Response {
  const photoUrl = fileUrl(env, content.photoKey) ?? undefined;
  const body = `${foldLines(buildVCard(content, { photoUrl }))}\r\n`;
  const name = safeFileName([content.firstName, content.lastName].filter(Boolean).join(' '), 'contact');
  return new Response(body, { headers: downloadHeaders('text/vcard; charset=utf-8', `${name}.vcf`) });
}

/** iCalendar download with a stable UID per code and DTSTAMP = now. */
export function icsResponse(content: EventContent, codeId: string, now = Date.now()): Response {
  const ics = buildICalendar(content, {
    uid: `${codeId}@${BRAND.domain}`,
    now,
    prodId: `-//${BRAND.name}//Event//EN`,
  });
  const body = `${foldLines(ics.replace(/\r\n$/, ''))}\r\n`;
  const name = safeFileName(content.title, 'event');
  return new Response(body, { headers: downloadHeaders('text/calendar; charset=utf-8', `${name}.ics`) });
}
