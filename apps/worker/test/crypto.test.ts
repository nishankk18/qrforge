import { BASE62_ALPHABET } from '@qrforge/shared';
import { describe, expect, it } from 'vitest';
import {
  base64UrlToBytes,
  bytesToBase64Url,
  hmacBase64,
  hmacHex,
  pbkdf2Hash,
  pbkdf2Verify,
  sha256Hex,
  signPayload,
  signValue,
  timingSafeEqual,
  unsignValue,
  verifyPayload,
} from '../src/lib/crypto';
import { newId, newSlug, randomToken } from '../src/lib/ids';

describe('hashing', () => {
  it('sha256Hex matches the FIPS test vector', async () => {
    expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('hmacHex / hmacBase64 match known vectors', async () => {
    const msg = 'The quick brown fox jumps over the lazy dog';
    expect(await hmacHex('key', msg)).toBe(
      'f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8',
    );
    expect(await hmacBase64('key', msg)).toBe('97yD9DBThCSxMpjmqm+xQ+9NWaFJRhdZl0edvC0aPNg=');
  });

  it('timingSafeEqual', () => {
    expect(timingSafeEqual('abc', 'abc')).toBe(true);
    expect(timingSafeEqual('abc', 'abd')).toBe(false);
    expect(timingSafeEqual('abc', 'abcd')).toBe(false);
  });

  it('base64url round trip', () => {
    const bytes = new Uint8Array([0, 250, 251, 252, 253, 254, 255]);
    expect([...base64UrlToBytes(bytesToBase64Url(bytes))]).toEqual([...bytes]);
    expect(bytesToBase64Url(bytes)).not.toMatch(/[+/=]/);
  });
});

describe('pbkdf2', () => {
  it('hashes with 10k iterations and verifies', async () => {
    const hash = await pbkdf2Hash('open sesame');
    expect(hash).toMatch(/^pbkdf2\$10000\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
    expect(await pbkdf2Verify('open sesame', hash)).toBe(true);
    expect(await pbkdf2Verify('open sesame!', hash)).toBe(false);
  });

  it('salts every hash', async () => {
    expect(await pbkdf2Hash('x')).not.toBe(await pbkdf2Hash('x'));
  });

  it('rejects malformed hashes', async () => {
    for (const bad of [null, '', 'plain', 'pbkdf2$10$a$b', 'bcrypt$10000$a$b', 'pbkdf2$10000$!!$!!']) {
      expect(await pbkdf2Verify('x', bad)).toBe(false);
    }
  });
});

describe('signed values', () => {
  it('sign / unsign detects tampering', async () => {
    const signed = await signValue('secret', 'slug:abc');
    expect(await unsignValue('secret', signed)).toBe('slug:abc');
    expect(await unsignValue('other', signed)).toBeNull();
    expect(await unsignValue('secret', signed.replace('abc', 'abd'))).toBeNull();
    expect(await unsignValue('secret', 'nodot')).toBeNull();
  });

  it('signed payloads expire', async () => {
    const token = await signPayload('secret', { state: 'x' }, 60_000);
    expect(await verifyPayload<{ state: string }>('secret', token)).toMatchObject({ state: 'x' });
    const expired = await signPayload('secret', { state: 'x' }, -1);
    expect(await verifyPayload('secret', expired)).toBeNull();
  });
});

describe('ids', () => {
  it('newId is 21 url-safe chars', () => {
    const id = newId();
    expect(id).toMatch(/^[A-Za-z0-9_-]{21}$/);
    expect(new Set(Array.from({ length: 200 }, () => newId())).size).toBe(200);
  });

  it('newSlug is base62', () => {
    const slug = newSlug();
    expect(slug).toHaveLength(7);
    for (const ch of slug) expect(BASE62_ALPHABET).toContain(ch);
    expect(newSlug(10)).toHaveLength(10);
  });

  it('randomToken is 32 bytes base64url', () => {
    expect(randomToken()).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});
