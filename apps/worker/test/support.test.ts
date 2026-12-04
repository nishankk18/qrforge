import type { ListTicketsResponse, TicketDetail } from '@qrforge/shared/api';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { TicketMessageRow, TicketRow } from '../src/lib/db';
import { devOutbox } from '../src/lib/email';
import { greetingName } from '../src/emails/support';
import { sniffImage } from '../src/routes/support';
import { call, createTestEnv, insertCode, loginAs, resetDb, type TestEnv } from './helpers';

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv();
});
afterAll(async () => {
  await env?.dispose();
});
beforeEach(async () => {
  await resetDb(env);
  devOutbox.length = 0;
});
afterEach(() => {
  delete env.RL_PUBLIC;
});

const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52,
]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46]);
const WEBP = new Uint8Array(
  [...'RIFF']
    .map((ch) => ch.charCodeAt(0))
    .concat(
      [36, 0, 0, 0],
      [...'WEBPVP8 '].map((ch) => ch.charCodeAt(0)),
    ),
);

const valid = {
  name: 'Ann Lee',
  email: 'Ann@Example.com',
  topic: 'scanning',
  message: 'My menu code opens the wrong page since this morning.',
};

async function ticket(id: string) {
  return env.DB.prepare('SELECT * FROM tickets WHERE id = ?').bind(id).first<TicketRow>();
}

function form(fields: Record<string, string>, file?: File): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  if (file) fd.set('attachment', file);
  return fd;
}

describe('greetingName', () => {
  it('uses the first name only when it looks like a name', () => {
    expect(greetingName('Ann Lee')).toBe('Ann');
    expect(greetingName('  José  María ')).toBe('José');
    expect(greetingName("O'Neil")).toBe("O'Neil");
    expect(greetingName('http://spam.biz')).toBeNull();
    expect(greetingName('WIN$$$')).toBeNull();
    expect(greetingName('<b>x</b>')).toBeNull();
  });
});

describe('sniffImage', () => {
  it('detects PNG, JPEG and WebP by magic bytes', () => {
    expect(sniffImage(PNG)?.ext).toBe('png');
    expect(sniffImage(JPEG)?.ext).toBe('jpg');
    expect(sniffImage(WEBP)?.ext).toBe('webp');
    expect(sniffImage(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(sniffImage(new Uint8Array())).toBeNull();
  });
});

describe('POST /api/support/tickets', () => {
  it('JSON: stores the ticket + first message and emails support and the customer', async () => {
    const res = await call(env, 'POST', '/api/support/tickets', { json: { ...valid, codeLink: '' } });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    await res.flush();

    const row = await ticket(id);
    expect(row).toMatchObject({
      name: 'Ann Lee',
      email: 'ann@example.com',
      topic: 'scanning',
      status: 'open',
      priority: 'normal',
      org_id: null,
      user_id: null,
      code_link: null,
      attachment_key: null,
    });
    const msgs = await env.DB.prepare('SELECT * FROM ticket_messages WHERE ticket_id = ?')
      .bind(id)
      .all<TicketMessageRow>();
    expect(msgs.results).toHaveLength(1);
    expect(msgs.results[0]).toMatchObject({ author: 'customer', body: valid.message });

    expect(devOutbox).toHaveLength(2);
    const toSupport = devOutbox.find((m) => m.to === 'support@qrforge.example');
    expect(toSupport?.replyTo).toBe('ann@example.com');
    expect(toSupport?.text).toContain(valid.message);
    const autoReply = devOutbox.find((m) => m.to === 'ann@example.com');
    expect(autoReply?.subject).toContain(id.slice(0, 8));
    expect(autoReply?.text).toContain('Hi Ann,');
    // The public form must not be usable to send arbitrary text: the auto-reply never echoes the message.
    expect(autoReply?.text).not.toContain(valid.message);
    expect(autoReply?.html).not.toContain(valid.message);
  });

  it('multipart with a screenshot: stored in R2 under t/<ticketId>/ with the sniffed type', async () => {
    const res = await call(env, 'POST', '/api/support/tickets', {
      formData: form(
        { ...valid, topic: 'design', codeLink: 'https://q.example/abc' },
        new File([PNG], 'shot.png', { type: 'image/png' }),
      ),
    });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    await res.flush();
    const row = await ticket(id);
    expect(row?.topic).toBe('design');
    expect(row?.code_link).toBe('https://q.example/abc');
    expect(row?.attachment_key).toMatch(new RegExp(`^t/${id}/[A-Za-z0-9_-]+\\.png$`));
    const obj = await env.FILES.get(row!.attachment_key!);
    expect(obj?.httpMetadata?.contentType).toBe('image/png');
    expect(new Uint8Array(await obj!.arrayBuffer())).toEqual(PNG);
    const toSupport = devOutbox.find((m) => m.to === 'support@qrforge.example');
    expect(toSupport?.text).toContain(`http://localhost:8787/api/admin/tickets/${id}/attachment`);
  });

  it('multipart without a file (empty file input) is fine', async () => {
    const fd = form(valid);
    fd.set('attachment', new File([], ''));
    const res = await call(env, 'POST', '/api/support/tickets', { formData: fd });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    expect((await ticket(id))?.attachment_key).toBeNull();
  });

  it('rejects attachments that are not PNG/JPEG/WebP, whatever their name or type says (415)', async () => {
    const svg = new File(
      ['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'],
      'x.png',
      {
        type: 'image/png',
      },
    );
    const res = await call(env, 'POST', '/api/support/tickets', { formData: form(valid, svg) });
    expect(res.status).toBe(415);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM tickets').first('n')).toBe(0);
  });

  it('rejects attachments over 5 MB (413)', async () => {
    const big = new Uint8Array(5 * 1024 * 1024 + 1);
    big.set(PNG);
    const res = await call(env, 'POST', '/api/support/tickets', {
      formData: form(valid, new File([big], 'big.png', { type: 'image/png' })),
    });
    expect(res.status).toBe(413);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM tickets').first('n')).toBe(0);
  });

  it('honeypot: a filled "website" field gets a fake success and nothing is stored or sent', async () => {
    const res = await call(env, 'POST', '/api/support/tickets', {
      json: { ...valid, website: 'http://spam.biz' },
    });
    expect(res.status).toBe(201);
    expect(((await res.json()) as { id: string }).id).toBeTruthy();
    await res.flush();
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM tickets').first('n')).toBe(0);
    expect(devOutbox).toHaveLength(0);
  });

  it('validates fields with the shared schema', async () => {
    const res = await call(env, 'POST', '/api/support/tickets', {
      json: { name: '', email: 'nope', topic: 'lottery', message: 'short' },
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string; fields: Record<string, string> } };
    expect(body.error.code).toBe('validation');
    expect(Object.keys(body.error.fields).sort()).toEqual(['email', 'message', 'name', 'topic']);
  });

  it('malformed JSON → 400', async () => {
    const res = await call(env, 'POST', '/api/support/tickets', {
      body: '{nope',
      headers: { 'Content-Type': 'application/json' },
    });
    expect(res.status).toBe(400);
  });

  it('logged-in Professional workspace → priority high, linked to user and org', async () => {
    const { cookie, userId, orgId } = await loginAs(env, 'pro@example.com', { plan: 'professional' });
    const res = await call(env, 'POST', '/api/support/tickets', { cookie, orgId, json: valid });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    await res.flush();
    expect(await ticket(id)).toMatchObject({ priority: 'high', user_id: userId, org_id: orgId });
    expect(devOutbox.find((m) => m.to === 'support@qrforge.example')?.subject).toContain('[PRIORITY]');
  });

  it('logged-in Advanced / trial workspace → normal priority', async () => {
    for (const plan of ['advanced', 'trial'] as const) {
      const { cookie, orgId } = await loginAs(env, `${plan}@example.com`, { plan });
      const res = await call(env, 'POST', '/api/support/tickets', { cookie, orgId, json: valid });
      const { id } = (await res.json()) as { id: string };
      expect((await ticket(id))?.priority).toBe('normal');
    }
  });

  it('a foreign X-Org-Id never grants priority (membership is checked)', async () => {
    const pro = await loginAs(env, 'pro@example.com', { plan: 'professional' });
    const starter = await loginAs(env, 'st@example.com', { plan: 'starter' });
    const res = await call(env, 'POST', '/api/support/tickets', {
      cookie: starter.cookie,
      orgId: pro.orgId,
      json: valid,
    });
    const { id } = (await res.json()) as { id: string };
    expect(await ticket(id)).toMatchObject({ priority: 'normal', org_id: starter.orgId });
  });

  it('abuse report pointing at one of our codes is flagged high and names the code for staff', async () => {
    const owner = await loginAs(env, 'owner@example.com', { plan: 'starter' });
    const code = await insertCode(env, { orgId: owner.orgId, slug: 'phish12' });
    const res = await call(env, 'POST', '/api/support/tickets', {
      json: {
        ...valid,
        topic: 'abuse',
        codeLink: 'http://localhost:8787/phish12',
        message: 'This code leads to a fake bank login page.',
      },
    });
    const { id } = (await res.json()) as { id: string };
    await res.flush();
    expect((await ticket(id))?.priority).toBe('high');
    const toSupport = devOutbox.find((m) => m.to === 'support@qrforge.example');
    expect(toSupport?.text).toContain(code.id);
    expect(toSupport?.subject).toContain('[abuse]');
  });

  it('rate limited per IP → 429', async () => {
    env.RL_PUBLIC = { limit: async () => ({ success: false }) };
    const res = await call(env, 'POST', '/api/support/tickets', { json: valid });
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBeTruthy();
  });

  it('auto-replies are capped per address (tickets are still stored and sent to support)', async () => {
    for (let i = 0; i < 4; i++) {
      const res = await call(env, 'POST', '/api/support/tickets', {
        json: { ...valid, name: 'http://spam.biz' },
      });
      expect(res.status).toBe(201);
      await res.flush();
    }
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM tickets').first('n')).toBe(4);
    expect(devOutbox.filter((m) => m.to === 'support@qrforge.example')).toHaveLength(4);
    const replies = devOutbox.filter((m) => m.to === 'ann@example.com');
    expect(replies).toHaveLength(3);
    // a name that is not a plain name is not echoed either
    expect(replies[0].text.startsWith('Hi,')).toBe(true);
    expect(replies[0].text).not.toContain('spam.biz');
  });

  it('rate-limit key is the client IP', async () => {
    const keys: string[] = [];
    env.RL_PUBLIC = {
      limit: async ({ key }) => {
        keys.push(key);
        return { success: true };
      },
    };
    await call(env, 'POST', '/api/support/tickets', {
      json: valid,
      headers: { 'CF-Connecting-IP': '203.0.113.9' },
    });
    expect(keys).toEqual(['public:ticket:203.0.113.9']);
  });
});

describe('GET /api/support/tickets', () => {
  it('401 when logged out', async () => {
    expect((await call(env, 'GET', '/api/support/tickets')).status).toBe(401);
  });

  it('lists tickets by user id or email only', async () => {
    const me = await loginAs(env, 'me@example.com');
    // sent while logged in
    await call(env, 'POST', '/api/support/tickets', {
      cookie: me.cookie,
      json: { ...valid, email: 'other-address@example.com' },
    });
    // sent logged out with my email
    await call(env, 'POST', '/api/support/tickets', { json: { ...valid, email: 'ME@example.com' } });
    // someone else
    await call(env, 'POST', '/api/support/tickets', { json: { ...valid, email: 'stranger@example.com' } });

    const res = await call(env, 'GET', '/api/support/tickets', { cookie: me.cookie });
    expect(res.status).toBe(200);
    const body = (await res.json()) as ListTicketsResponse;
    expect(body.total).toBe(2);
    expect(body.items).toHaveLength(2);
    expect(body.items[0]).toMatchObject({ topic: 'scanning', status: 'open', priority: 'normal' });
    expect(body.items[0].preview).toBe(valid.message);

    const page2 = (await (
      await call(env, 'GET', '/api/support/tickets', { cookie: me.cookie, query: { page: 2, pageSize: 1 } })
    ).json()) as ListTicketsResponse;
    expect(page2.items).toHaveLength(1);
    expect(page2.total).toBe(2);
  });
});

describe('customer ticket thread', () => {
  async function createTicket(cookie?: string, extra: Record<string, string> = {}) {
    const res = await call(env, 'POST', '/api/support/tickets', { cookie, json: { ...valid, ...extra } });
    expect(res.status).toBe(201);
    await res.flush();
    return ((await res.json()) as { id: string }).id;
  }

  it('GET /tickets/:id returns the thread for the owner (by user id or by email) only', async () => {
    const ann = await loginAs(env, 'ann@example.com');
    const id = await createTicket(); // public form, matched by email
    await env.DB.prepare(
      `INSERT INTO ticket_messages (id, ticket_id, author, body, created_at) VALUES ('staff1', ?, 'staff', 'Try again now', ?)`,
    )
      .bind(id, Date.now() + 1)
      .run();

    const res = await call(env, 'GET', `/api/support/tickets/${id}`, { cookie: ann.cookie });
    expect(res.status).toBe(200);
    const t = (await res.json()) as TicketDetail;
    expect(t).toMatchObject({ id, topic: 'scanning', status: 'open', message: valid.message, attachmentUrl: null });
    expect(t.messages.map((m) => [m.author, m.body])).toEqual([
      ['customer', valid.message],
      ['staff', 'Try again now'],
    ]);

    const bob = await loginAs(env, 'bob@example.com');
    expect((await call(env, 'GET', `/api/support/tickets/${id}`, { cookie: bob.cookie })).status).toBe(404);
    expect((await call(env, 'GET', `/api/support/tickets/${id}`)).status).toBe(401);
    expect((await call(env, 'GET', '/api/support/tickets/nope', { cookie: ann.cookie })).status).toBe(404);

    // A ticket sent while logged in with another email is still the user's (user id match).
    const carl = await loginAs(env, 'carl@example.com');
    const mine = await createTicket(carl.cookie, { email: 'carl.private@example.com' });
    expect((await call(env, 'GET', `/api/support/tickets/${mine}`, { cookie: carl.cookie })).status).toBe(200);
  });

  it('POST /tickets/:id/messages stores the reply, reopens the ticket and emails support', async () => {
    const ann = await loginAs(env, 'ann@example.com');
    const id = await createTicket(ann.cookie);
    await env.DB.prepare(`UPDATE tickets SET status = 'closed' WHERE id = ?`).bind(id).run();
    devOutbox.length = 0;

    const res = await call(env, 'POST', `/api/support/tickets/${id}/messages`, {
      cookie: ann.cookie,
      json: { body: '  Still broken on Android.  ' },
    });
    expect(res.status).toBe(200);
    await res.flush();
    const t = (await res.json()) as TicketDetail;
    expect(t.status).toBe('open');
    expect(t.messages.at(-1)).toMatchObject({ author: 'customer', body: 'Still broken on Android.' });
    expect((await ticket(id))!.status).toBe('open');

    expect(devOutbox).toHaveLength(1);
    expect(devOutbox[0].to).toBe('support@qrforge.example');
    expect(devOutbox[0].replyTo).toBe('ann@example.com');
    expect(devOutbox[0].subject).toMatch(/Customer reply/);
    expect(devOutbox[0].text).toContain('Still broken on Android.');
    expect(devOutbox[0].text).toMatch(/reopened/);

    const bob = await loginAs(env, 'bob@example.com');
    const foreign = await call(env, 'POST', `/api/support/tickets/${id}/messages`, {
      cookie: bob.cookie,
      json: { body: 'hi' },
    });
    expect(foreign.status).toBe(404);
    const empty = await call(env, 'POST', `/api/support/tickets/${id}/messages`, {
      cookie: ann.cookie,
      json: { body: '   ' },
    });
    expect(empty.status).toBe(400);
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM ticket_messages WHERE ticket_id = ?')
      .bind(id)
      .first<number>('n');
    expect(count).toBe(2);
  });

  it('the customer can open their own screenshot', async () => {
    const ann = await loginAs(env, 'ann@example.com');
    const res = await call(env, 'POST', '/api/support/tickets', {
      cookie: ann.cookie,
      formData: form(valid, new File([PNG], 'shot.png', { type: 'image/png' })),
    });
    const { id } = (await res.json()) as { id: string };
    const t = (await (await call(env, 'GET', `/api/support/tickets/${id}`, { cookie: ann.cookie })).json()) as TicketDetail;
    expect(t.attachmentUrl).toBe(`http://localhost:8787/api/support/tickets/${id}/attachment`);
    const file = await call(env, 'GET', `/api/support/tickets/${id}/attachment`, { cookie: ann.cookie });
    expect(file.status).toBe(200);
    expect(file.headers.get('Content-Type')).toBe('image/png');
    const bob = await loginAs(env, 'bob@example.com');
    expect((await call(env, 'GET', `/api/support/tickets/${id}/attachment`, { cookie: bob.cookie })).status).toBe(404);
  });
});

describe('POST /api/support/votes', () => {
  it('stores a vote', async () => {
    const res = await call(env, 'POST', '/api/support/votes', {
      json: { slug: 'getting-started/create-your-first-code', helpful: true },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    const row = await env.DB.prepare('SELECT slug, up, down FROM article_vote_totals').first();
    expect(row).toEqual({ slug: 'getting-started/create-your-first-code', up: 1, down: 0 });
  });

  it('counts votes per article in one row (one D1 row write per vote)', async () => {
    for (const helpful of [true, true, false]) {
      const res = await call(env, 'POST', '/api/support/votes', { json: { slug: 'billing/plans', helpful } });
      expect(res.status).toBe(200);
    }
    const res = await env.DB.prepare(
      `INSERT INTO article_vote_totals (slug, up, down) VALUES ('billing/plans', 1, 0)
       ON CONFLICT (slug) DO UPDATE SET up = up + excluded.up, down = down + excluded.down`,
    ).run();
    expect(res.meta.rows_written).toBe(1);
    expect(await env.DB.prepare('SELECT up, down FROM article_vote_totals').first()).toEqual({ up: 3, down: 1 });
  });

  it('accepts JSON sent as text/plain (sendBeacon)', async () => {
    const res = await call(env, 'POST', '/api/support/votes', {
      body: JSON.stringify({ slug: 'billing/change-plan', helpful: false }),
      headers: { 'Content-Type': 'text/plain' },
    });
    expect(res.status).toBe(200);
    expect(await env.DB.prepare('SELECT down FROM article_vote_totals').first('down')).toBe(1);
  });

  it.each([
    [{ slug: '../etc/passwd', helpful: true }],
    [{ slug: 'Getting Started', helpful: true }],
    [{ slug: '', helpful: true }],
    [{ slug: 'ok-slug', helpful: 'yes' }],
    [{ slug: 'ok-slug' }],
  ])('rejects %j', async (json) => {
    const res = await call(env, 'POST', '/api/support/votes', { json });
    expect(res.status).toBe(400);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM article_vote_totals').first('n')).toBe(0);
  });

  it('rate limited → 429', async () => {
    env.RL_PUBLIC = { limit: async () => ({ success: false }) };
    const res = await call(env, 'POST', '/api/support/votes', { json: { slug: 'a', helpful: true } });
    expect(res.status).toBe(429);
  });
});
