/** Random identifiers (Web Crypto; no dependencies). */
import { BASE62_ALPHABET, DEFAULT_SLUG_LENGTH } from '@qrforge/shared';
import { bytesToBase64Url } from './crypto';

const NANOID_ALPHABET = 'useandom-26T198340PX75pxJACKVERYMINDBUSHWOLF_GQZbfghjklqvwyzrict';

/** 21-char URL-safe nanoid (126 bits). Used for all primary keys. */
export function newId(size = 21): string {
  const bytes = crypto.getRandomValues(new Uint8Array(size));
  let id = '';
  for (let i = 0; i < size; i++) id += NANOID_ALPHABET[bytes[i] & 63];
  return id;
}

/** Unbiased random string from `alphabet` (rejection sampling). */
export function randomString(length: number, alphabet: string): string {
  const mask = (2 << Math.floor(Math.log2(alphabet.length - 1))) - 1;
  let out = '';
  while (out.length < length) {
    const bytes = crypto.getRandomValues(new Uint8Array(length * 2));
    for (let i = 0; i < bytes.length && out.length < length; i++) {
      const idx = bytes[i] & mask;
      if (idx < alphabet.length) out += alphabet[idx];
    }
  }
  return out;
}

/** Short-link slug, base62 (default 7 chars ≈ 3.5e12 combinations). */
export function newSlug(length = DEFAULT_SLUG_LENGTH): string {
  return randomString(length, BASE62_ALPHABET);
}

/** 32 random bytes, base64url (session / magic-link / invite tokens). */
export function randomToken(bytes = 32): string {
  return bytesToBase64Url(crypto.getRandomValues(new Uint8Array(bytes)));
}
