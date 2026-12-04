/**
 * W-AUTH unit tests (no Miniflare): Resend client, rate-limit helpers, OAuth helpers and email templates.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  inviteEmail,
  layout,
  magicLinkEmail,
  staffReplyEmail,
  ticketReceivedEmail,
  ticketToSupportEmail,
  trialEndingEmail,
  welcomeEmail,
  type EmailContent,
} from '../src/emails';
import { dataDeletionWarningEmail, planEndedEmail } from '../src/emails/expiry';
import type { Env, RateLimitBinding } from '../src/env';
import { bytesToBase64Url, utf8 } from '../src/lib/crypto';
import { RESEND_ENDPOINT, devOutbox, sendEmail, sendEmailOrThrow } from '../src/lib/email';
import { HttpError } from '../src/lib/http';
import {
  OAuthError,
  buildGoogleAuthUrl,
  createPkcePair,
  decodeJwtPayload,
  pkceChallenge,
  verifyGoogleIdToken,
} from '../src/lib/oauth';
import { checkRateLimit, ipKey } from '../src/lib/ratelimit';
import { TEST_VARS } from './helpers';

const baseEnv = { ...TEST_VARS } as unknown as Env;

beforeEach(() => {
  devOutbox.length = 0;
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const msg = { to: 'ann@example.com', subject: 'Hello', html: '<p>Hi</p>', text: 'Hi' };

function stubFetch(...responses: (Response | Error)[]) {
  const mock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => {
    const next = responses.shift();
    if (!next) throw new Error('no more stubbed responses');
    if (next instanceof Error) throw next;
    return next;
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

// ───────────────────────── email ─────────────────────────

describe('sendEmail', () => {
  it('without RESEND_API_KEY: records in devOutbox, logs, never calls the network', async () => {
    const mock = stubFetch();
    const r = await sendEmail(baseEnv, msg);
    expect(r).toEqual({ ok: true, logged: true });
    expect(devOutbox).toHaveLength(1);
    expect(mock).not.toHaveBeenCalled();
  });

  it('does not log message bodies outside development', async () => {
    const log = vi.spyOn(console, 'log');
    const warn = vi.spyOn(console, 'warn');
    await sendEmail({ ...baseEnv, ENVIRONMENT: 'production' } as Env, { ...msg, text: 'secret-link' });
    expect(log).not.toHaveBeenCalled();
    expect(warn.mock.calls.flat().join(' ')).not.toContain('secret-link');
  });

  it('sends the Resend payload with auth, reply-to default and tags', async () => {
    const mock = stubFetch(Response.json({ id: 'email_123' }));
    const env = { ...baseEnv, RESEND_API_KEY: 're_key' } as Env;
    const r = await sendEmail(env, {
      ...msg,
      subject: 'Line\r\nBcc: x@evil.example',
      tags: [{ name: 'category', value: 'magic link' }],
      idempotencyKey: 'key-1',
    });
    expect(r).toEqual({ ok: true, id: 'email_123' });
    expect(mock).toHaveBeenCalledTimes(1);
    const [url, init] = mock.mock.calls[0];
    expect(url).toBe(RESEND_ENDPOINT);
    const headers = init!.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer re_key');
    expect(headers['Idempotency-Key']).toBe('key-1');
    const body = JSON.parse(String(init!.body));
    expect(body).toMatchObject({
      from: TEST_VARS.EMAIL_FROM,
      to: ['ann@example.com'],
      subject: 'Line Bcc: x@evil.example',
      html: '<p>Hi</p>',
      text: 'Hi',
      reply_to: TEST_VARS.SUPPORT_EMAIL,
      tags: [{ name: 'category', value: 'magic_link' }],
    });
  });

  it('permanent errors (4xx) are reported, not thrown, and not retried', async () => {
    const mock = stubFetch(new Response('{"message":"invalid"}', { status: 422 }));
    const r = await sendEmail({ ...baseEnv, RESEND_API_KEY: 'k' } as Env, msg);
    expect(r).toEqual({ ok: false, error: 'resend_422' });
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it('transient errors are retried once', async () => {
    const mock = stubFetch(new Response('busy', { status: 503 }), Response.json({ id: 'ok-2' }));
    const r = await sendEmail({ ...baseEnv, RESEND_API_KEY: 'k' } as Env, msg);
    expect(r).toEqual({ ok: true, id: 'ok-2' });
    expect(mock).toHaveBeenCalledTimes(2);
  });

  it('network failures end as ok:false', async () => {
    stubFetch(new TypeError('fetch failed'), new TypeError('fetch failed'));
    const r = await sendEmail({ ...baseEnv, RESEND_API_KEY: 'k' } as Env, msg);
    expect(r).toEqual({ ok: false, error: 'network' });
  });

  it('refuses obviously invalid recipients', async () => {
    const r = await sendEmail(baseEnv, { ...msg, to: 'not-an-address' });
    expect(r).toEqual({ ok: false, error: 'invalid_recipient' });
    expect(devOutbox).toHaveLength(0);
  });

  it('sendEmailOrThrow turns failures into a generic 500', async () => {
    stubFetch(new Response('nope', { status: 401 }));
    const err = await sendEmailOrThrow({ ...baseEnv, RESEND_API_KEY: 'k' } as Env, msg).catch((e) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect((err as HttpError).code).toBe('internal');
    expect((err as HttpError).status).toBe(500);
    expect((err as HttpError).message).not.toMatch(/resend|401/i);
  });
});

// ───────────────────────── rate limit ─────────────────────────

describe('rate limit helpers', () => {
  it('missing or failing bindings allow the request', async () => {
    expect(await checkRateLimit(undefined, 'k')).toBe(true);
    const broken: RateLimitBinding = {
      limit: async () => {
        throw new Error('down');
      },
    };
    expect(await checkRateLimit(broken, 'k')).toBe(true);
    const deny: RateLimitBinding = { limit: async () => ({ success: false }) };
    expect(await checkRateLimit(deny, 'k')).toBe(false);
  });

  it('keys are bounded in length', async () => {
    const seen: string[] = [];
    await checkRateLimit({ limit: async ({ key }) => (seen.push(key), { success: true }) }, 'x'.repeat(1000));
    expect(seen[0].length).toBe(256);
  });

  it('ipKey groups IPv6 addresses by /64 and unwraps IPv4-mapped addresses', () => {
    expect(ipKey('203.0.113.7')).toBe('203.0.113.7');
    expect(ipKey('2001:db8:abcd:12:1:2:3:4')).toBe('2001:db8:abcd:12::/64');
    expect(ipKey('2001:DB8:abcd:0012:ffff::1')).toBe('2001:db8:abcd:12::/64');
    expect(ipKey('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(ipKey('::ffff:198.51.100.4')).toBe('198.51.100.4');
    expect(ipKey('')).toBe('unknown');
  });
});

// ───────────────────────── OAuth ─────────────────────────

function jwt(payload: Record<string, unknown>): string {
  const enc = (o: unknown) => bytesToBase64Url(utf8(JSON.stringify(o)));
  return `${enc({ alg: 'RS256' })}.${enc(payload)}.sig`;
}

describe('OAuth helpers', () => {
  it('pkceChallenge matches the RFC 7636 appendix B example', async () => {
    expect(await pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    );
    const pair = await createPkcePair();
    expect(pair.verifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    expect(pair.challenge).toBe(await pkceChallenge(pair.verifier));
  });

  it('buildGoogleAuthUrl sets every required parameter', () => {
    const url = new URL(
      buildGoogleAuthUrl(
        { GOOGLE_CLIENT_ID: 'cid', API_URL: 'https://api.qrforge.example/' },
        { state: 's', codeChallenge: 'c', nonce: 'n' },
      ),
    );
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: 'cid',
      redirect_uri: 'https://api.qrforge.example/api/auth/google/callback',
      response_type: 'code',
      scope: 'openid email profile',
      state: 's',
      nonce: 'n',
      code_challenge: 'c',
      code_challenge_method: 'S256',
    });
  });

  it('decodeJwtPayload rejects malformed tokens', () => {
    expect(decodeJwtPayload(jwt({ a: 1 }))).toEqual({ a: 1 });
    for (const bad of ['', 'a.b', 'a.!!!.c', `x.${bytesToBase64Url(utf8('"str"'))}.y`]) {
      expect(() => decodeJwtPayload(bad)).toThrow(OAuthError);
    }
  });

  it('verifyGoogleIdToken checks claims and normalises the profile', () => {
    const now = Date.now();
    const claims = {
      iss: 'accounts.google.com',
      aud: 'cid',
      sub: '123',
      email: 'Ann@Example.COM',
      email_verified: 'true',
      name: 'Ann',
      picture: 'http://insecure.example/p.png',
      nonce: 'n',
      exp: Math.floor(now / 1000) + 60,
    };
    const env = { GOOGLE_CLIENT_ID: 'cid' };
    expect(verifyGoogleIdToken(env, jwt(claims), { nonce: 'n', now })).toEqual({
      sub: '123',
      email: 'ann@example.com',
      name: 'Ann',
      avatarUrl: null, // non-https pictures are dropped
    });
    const reason = (over: Record<string, unknown>) => {
      try {
        verifyGoogleIdToken(env, jwt({ ...claims, ...over }), { nonce: 'n', now });
        return 'ok';
      } catch (e) {
        return (e as OAuthError).reason;
      }
    };
    expect(reason({ aud: ['cid', 'other'], azp: 'other' })).toBe('audience');
    expect(reason({ aud: ['cid', 'other'], azp: 'cid' })).toBe('ok');
    expect(reason({ iat: Math.floor(now / 1000) + 3600 })).toBe('expired');
    expect(reason({ email_verified: false })).toBe('unverified');
    expect(reason({ email: undefined })).toBe('id_token');
    expect(reason({ nonce: undefined })).toBe('nonce');
  });
});

// ───────────────────────── templates ─────────────────────────

describe('email templates', () => {
  const evil = '<script>alert(1)</script>';
  const all: [string, EmailContent][] = [
    ['magicLink', magicLinkEmail({ url: 'https://api.example/verify?token=a&b=1' })],
    ['invite', inviteEmail({ url: 'https://app.example/invite?token=t', orgName: evil, inviterEmail: 'a@example.com', inviterName: evil, role: 'editor' })],
    ['welcome', welcomeEmail({ name: evil, appUrl: 'https://app.example/app' })],
    ['trialEnding', trialEndingEmail({ orgName: evil, daysLeft: 2, billingUrl: 'https://app.example/app/billing' })],
    [
      'planEnded',
      planEndedEmail({
        orgName: evil,
        keptUntil: Date.UTC(2027, 8, 30),
        billingUrl: 'https://app.example/app/billing?org=o1',
        privacyUrl: 'https://app.example/app/settings?tab=privacy&org=o1',
      }),
    ],
    [
      'dataDeletionWarning',
      dataDeletionWarningEmail({
        orgName: evil,
        endedAt: Date.UTC(2026, 8, 30),
        keptUntil: Date.UTC(2027, 8, 30),
        daysLeft: 30,
        billingUrl: 'https://app.example/app/billing?org=o1',
        privacyUrl: 'https://app.example/app/settings?tab=privacy&org=o1',
      }),
    ],
    ['ticketReceived', ticketReceivedEmail({ name: evil, ticketId: 'abcdef123456', topic: 'billing', message: evil })],
    [
      'ticketToSupport',
      ticketToSupportEmail({
        ticketId: 'abcdef123456',
        name: evil,
        email: 'a@example.com',
        topic: 'abuse',
        codeLink: null,
        message: evil,
        priority: 'high',
        orgId: null,
        attachmentUrl: null,
      }),
    ],
    ['staffReply', staffReplyEmail({ name: evil, ticketId: 'abcdef123456', message: evil })],
  ];

  it.each(all)('%s: escaped HTML, table layout, preheader, plain-text alternative', (_name, mail) => {
    expect(mail.subject.length).toBeGreaterThan(5);
    expect(mail.html).not.toContain('<script>');
    expect(mail.html).toContain('role="presentation"');
    expect(mail.html).toContain('<!doctype html>');
    expect(mail.html).toContain('display:none'); // preheader
    expect(mail.text.length).toBeGreaterThan(10);
    // plain text carries user text verbatim (not HTML) but never our markup
    expect(mail.text).not.toMatch(/<(table|p|a|div|span|td|tr|h1|strong)[\s>]/i);
  });

  it('customer-facing copy has no exclamation marks', () => {
    for (const [name, mail] of all) {
      if (name === 'ticketToSupport') continue;
      const visible = `${mail.subject}\n${mail.text}`.replace(/<script>alert\(1\)<\/script>/g, '');
      expect(visible, name).not.toContain('!');
    }
  });

  it('links survive escaping and appear in both parts', () => {
    const mail = magicLinkEmail({ url: 'https://api.example/verify?token=a&b=1' });
    expect(mail.html).toContain('href="https://api.example/verify?token=a&amp;b=1"');
    expect(mail.text).toContain('https://api.example/verify?token=a&b=1');
  });

  it('trial emails read prices and trial length from the shared plans', () => {
    expect(trialEndingEmail({ orgName: 'A', daysLeft: 1, billingUrl: 'u' }).subject).toContain('1 day');
    expect(trialEndingEmail({ orgName: 'A', daysLeft: 2, billingUrl: 'u' }).html).toContain('$9.99');
    expect(welcomeEmail({ name: null, appUrl: 'u' }).text).toContain('7-day trial');
  });

  it('layout escapes the title and preheader', () => {
    const html = layout({ title: evil, preheader: evil, heading: evil, bodyHtml: '<p>ok</p>' });
    expect(html).not.toContain('<script>');
    expect(html).toContain('<p>ok</p>');
  });
});
