import type { DesignTemplate, ListResponse } from '@qrforge/shared/api';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { call, createTestEnv, loginAs, resetDb, type LoginResult, type TestEnv } from './helpers';

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv();
});
afterAll(async () => {
  await env?.dispose();
});
beforeEach(async () => {
  await resetDb(env);
});

const api = (auth: LoginResult, method: string, path = '', json?: unknown) =>
  call(env, method, `/api/templates${path}`, { cookie: auth.cookie, orgId: auth.orgId, json });

describe('design templates', () => {
  it('saves normalised designs, lists newest first and deletes', async () => {
    const auth = await loginAs(env, 'ann@example.com');
    let res = await api(auth, 'POST', '', {
      name: 'Brand green',
      design: { fg: '#1f6f50', dotStyle: 'rounded' },
    });
    expect(res.status).toBe(201);
    const green = (await res.json()) as DesignTemplate;
    expect(green.design).toMatchObject({
      fg: '#1F6F50',
      bg: '#FFFFFF',
      dotStyle: 'rounded',
      ecc: 'M',
      margin: 4,
    });

    res = await api(auth, 'POST', '', {
      name: 'With logo',
      design: {
        logo: { key: `o/${auth.orgId}/logo.png`, size: 0.2 },
        frame: { style: 'caption', text: 'MENU' },
      },
    });
    const withLogo = (await res.json()) as DesignTemplate;
    expect(withLogo.design.ecc).toBe('H');
    expect(withLogo.design.frame).toMatchObject({ style: 'caption', text: 'MENU', color: '#17171B' });

    const list = (await (await api(auth, 'GET')).json()) as ListResponse<DesignTemplate>;
    expect(list.items.map((t) => t.name)).toEqual(['With logo', 'Brand green']);

    expect((await api(auth, 'DELETE', `/${green.id}`)).status).toBe(200);
    expect((await api(auth, 'DELETE', `/${green.id}`)).status).toBe(404);
  });

  it('validates the design', async () => {
    const auth = await loginAs(env, 'ann@example.com');
    let res = await api(auth, 'POST', '', { name: 'Bad', design: { fg: 'green' } });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { fields: Record<string, string> } }).error.fields).toHaveProperty(
      ['design.fg'],
    );
    res = await api(auth, 'POST', '', { name: 'Bad', design: { logo: { url: 'javascript:alert(1)' } } });
    expect(res.status).toBe(400);
    res = await api(auth, 'POST', '', { name: 'Blob', design: { logo: { url: 'blob:http://localhost/1' } } });
    expect(res.status).toBe(400);
    res = await api(auth, 'POST', '', {
      name: 'Theirs',
      design: { logo: { key: 'o/another-org/logo.png' } },
    });
    expect(res.status).toBe(400);
    res = await api(auth, 'POST', '', { name: '', design: {} });
    expect(res.status).toBe(400);
  });

  it('is scoped to the org and role', async () => {
    const a = await loginAs(env, 'a@example.com');
    const b = await loginAs(env, 'b@example.com');
    const viewer = await loginAs(env, 'viewer@example.com', { orgId: a.orgId, role: 'viewer' });
    const t = (await (await api(a, 'POST', '', { name: 'Mine', design: {} })).json()) as DesignTemplate;
    expect(((await (await api(b, 'GET')).json()) as ListResponse<DesignTemplate>).total).toBe(0);
    expect((await api(b, 'DELETE', `/${t.id}`)).status).toBe(404);
    expect((await api(viewer, 'GET')).status).toBe(200);
    expect((await api(viewer, 'POST', '', { name: 'x', design: {} })).status).toBe(403);
    expect((await api(viewer, 'DELETE', `/${t.id}`)).status).toBe(403);
    const expired = await loginAs(env, 'late@example.com', { plan: 'expired' });
    expect((await api(expired, 'POST', '', { name: 'x', design: {} })).status).toBe(402);
  });
});
