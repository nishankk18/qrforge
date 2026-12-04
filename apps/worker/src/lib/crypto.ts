/**
 * Web Crypto helpers: hashing, HMAC, constant-time compare, PBKDF2 passwords, signed values.
 * Runs on Workers and Node (tests) — only `crypto.subtle` / `crypto.getRandomValues`.
 */

const enc = new TextEncoder();
const dec = new TextDecoder();

export function utf8(s: string): Uint8Array<ArrayBuffer> {
  return enc.encode(s) as Uint8Array<ArrayBuffer>;
}

export function fromUtf8(bytes: Uint8Array): string {
  return dec.decode(bytes);
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlToBytes(s: string): Uint8Array<ArrayBuffer> {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  return base64ToBytes(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
}

function toBytes(data: string | Uint8Array): Uint8Array<ArrayBuffer> {
  return typeof data === 'string' ? utf8(data) : (new Uint8Array(data) as Uint8Array<ArrayBuffer>);
}

/** SHA-256 as lowercase hex. Used for session / magic-link / invite token ids. */
export async function sha256Hex(data: string | Uint8Array): Promise<string> {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256', toBytes(data))));
}

async function hmacKey(secret: string | Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', toBytes(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

/** Raw HMAC-SHA256 bytes. */
export async function hmacSha256(
  secret: string | Uint8Array,
  data: string | Uint8Array,
): Promise<Uint8Array> {
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret), toBytes(data));
  return new Uint8Array(sig);
}

/** HMAC-SHA256 as lowercase hex. */
export async function hmacHex(secret: string | Uint8Array, data: string | Uint8Array): Promise<string> {
  return bytesToHex(await hmacSha256(secret, data));
}

/** HMAC-SHA256 as standard base64 (Standard Webhooks signatures). */
export async function hmacBase64(secret: string | Uint8Array, data: string | Uint8Array): Promise<string> {
  return bytesToBase64(await hmacSha256(secret, data));
}

/** Constant-time string comparison (length differences return false immediately). */
export function timingSafeEqual(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ───────────────────────── PBKDF2 (code passwords only) ─────────────────────────

/** SPEC §6: 10k iterations keeps hashing inside the free-plan CPU budget. */
export const PBKDF2_ITERATIONS = 10_000;

async function pbkdf2(
  password: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number,
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', utf8(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    key,
    256,
  );
  return new Uint8Array(bits);
}

/** Returns `"pbkdf2$10000$<saltB64>$<hashB64>"`. */
export async function pbkdf2Hash(password: string, iterations = PBKDF2_ITERATIONS): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(password, salt, iterations);
  return `pbkdf2$${iterations}$${bytesToBase64(salt)}$${bytesToBase64(hash)}`;
}

/** Verifies a password against a `pbkdf2Hash` string (false for malformed hashes). */
export async function pbkdf2Verify(password: string, stored: string | null | undefined): Promise<boolean> {
  if (!stored) return false;
  const parts = stored.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 1000 || iterations > 1_000_000) return false;
  try {
    const hash = await pbkdf2(password, base64ToBytes(parts[2]), iterations);
    return timingSafeEqual(bytesToBase64(hash), parts[3]);
  } catch {
    return false;
  }
}

// ───────────────────────── signed values (cookies, OAuth state) ─────────────────────────

/** `value.signature` (HMAC-SHA256, base64url). `value` must not contain '.' ambiguity issues — we split on the last dot. */
export async function signValue(secret: string, value: string): Promise<string> {
  return `${value}.${bytesToBase64Url(await hmacSha256(secret, value))}`;
}

/** Returns the original value when the signature is valid, else null. */
export async function unsignValue(secret: string, signed: string | null | undefined): Promise<string | null> {
  if (!signed) return null;
  const i = signed.lastIndexOf('.');
  if (i <= 0) return null;
  const value = signed.slice(0, i);
  const expected = bytesToBase64Url(await hmacSha256(secret, value));
  return timingSafeEqual(expected, signed.slice(i + 1)) ? value : null;
}

/**
 * Signed, expiring JSON token: `base64url(JSON).sig`. Payload gets an `exp` (ms) field.
 * Use for short-lived cookies (OAuth state + PKCE verifier, code unlock cookies).
 */
export async function signPayload(
  secret: string,
  payload: Record<string, unknown>,
  ttlMs: number,
): Promise<string> {
  const body = bytesToBase64Url(utf8(JSON.stringify({ ...payload, exp: Date.now() + ttlMs })));
  return signValue(secret, body);
}

/** Verifies and decodes a `signPayload` token; null when invalid or expired. */
export async function verifyPayload<T extends Record<string, unknown>>(
  secret: string,
  token: string | null | undefined,
): Promise<(T & { exp: number }) | null> {
  const body = await unsignValue(secret, token);
  if (!body) return null;
  try {
    const data = JSON.parse(fromUtf8(base64UrlToBytes(body))) as T & { exp: number };
    if (typeof data.exp !== 'number' || data.exp < Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}
