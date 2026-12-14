import { afterEach, expect, it, vi } from 'vitest';
import { realCmsAdmin, issueRealPreview } from '../../../e2e/real/cms-admin';
import { copyHaModel, editHaDraft, archiveHaModel } from '../../../e2e/real/cms-ha-publication';
import { redactRealServiceText } from '../config';
import { realRecord } from '../../../e2e/real/content-http';
const id = '10000000-0000-4000-8000-000000000001';
const cloneId = '10000000-0000-4000-8000-000000000002';
const grant = 'g'.repeat(43);
const access = {
  cmsOrigin: 'https://cms.example',
  email: 'owner@example.test',
  password: 'A private CMS password',
  expiredGrant: '',
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
function session(changes: { ticketUrl?: string; expiresAt?: string } = {}) {
  const calls: { url: URL; init: RequestInit; body: Record<string, unknown> | null }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: URL, init: RequestInit) => {
      const body = typeof init.body === 'string' ? realRecord(JSON.parse(init.body)) : null;
      calls.push({ url, init, body });
      if (url.pathname === '/v1/auth/login')
        return Promise.resolve(Response.json({ token: 'private-cms-session' }));
      if (url.pathname === '/v1/auth/logout')
        return Promise.resolve(new Response(null, { status: 204 }));
      if (url.pathname.endsWith('/preview-tickets'))
        return Promise.resolve(
          Response.json(
            {
              ticketId: cloneId,
              expiresAt: changes.expiresAt ?? new Date(Date.now() + 300_000).toISOString(),
              url:
                changes.ticketUrl ??
                `https://app.example/api/content-preview?slug=native&locale=en&grant=${grant}`,
            },
            { status: 201 },
          ),
        );
      if (url.pathname.endsWith('/copies'))
        return Promise.resolve(
          Response.json({ id: cloneId, revision: 1, data: body?.data }, { status: 201 }),
        );
      return Promise.resolve(Response.json({ id: cloneId, revision: 3, data: { slug: 'native' } }));
    }),
  );
  return calls;
}
it('native preview tickets use the actual admin revision and no locally signed claims', async () => {
  const calls = session();
  const admin = await realCmsAdmin(access);
  try {
    const ticket = await issueRealPreview(admin, {
      id,
      revision: 7,
      slug: 'native',
      locale: 'en',
      appOrigin: 'https://app.example',
    });
    expect(ticket.grant === grant).toBe(true);
    expect(calls[1].url.pathname).toBe(`/v1/collections/models/documents/${id}/preview-tickets`);
    expect(calls[1].body).toEqual({ expectedRevision: 7, locale: 'en' });
    expect(
      new Headers(calls[1].init.headers).get('authorization') === 'Bearer private-cms-session',
    ).toBe(true);
    expect(redactRealServiceText(`grant=${grant} Bearer private-cms-session`)).not.toContain(grant);
  } finally {
    await admin.close();
  }
  expect(calls.at(-1)?.url.pathname).toBe('/v1/auth/logout');
});
it.each([
  {
    ticketUrl: `https://attacker.example/api/content-preview?slug=native&locale=en&grant=${grant}`,
  },
  {
    ticketUrl: `https://app.example/api/content-preview?slug=native&locale=en&grant=${grant}&grant=${grant}`,
  },
  { ticketUrl: `https://app.example/api/content-preview?slug=native&locale=zh&grant=${grant}` },
  { expiresAt: '2000-01-01T00:00:00.000Z' },
  { expiresAt: '2099-01-01T00:00:00.000Z' },
])('invalid CMS ticket %j never reaches the browser', async (change) => {
  session(change);
  const admin = await realCmsAdmin(access);
  try {
    await expect(
      issueRealPreview(admin, {
        id,
        revision: 7,
        slug: 'native',
        locale: 'en',
        appOrigin: 'https://app.example',
      }),
    ).rejects.toThrow('invalid opaque');
  } finally {
    await admin.close();
  }
});
it('HA creates an independent native copy and mutates or archives only its new UUID', async () => {
  const calls = session();
  const admin = await realCmsAdmin(access);
  try {
    const clone = await copyHaModel(admin, id, 'en');
    expect(clone.id).toBe(cloneId);
    expect(clone.slug).toMatch(/^cms-ha-/);
    expect(clone.modelId).toMatch(/^oneaster-ha\//);
    await editHaDraft(admin, clone, 'Unpublished marker');
    await archiveHaModel(admin, clone);
    const writes = calls.filter((call) => ['PATCH', 'DELETE'].includes(call.init.method ?? ''));
    expect(writes.map((call) => call.url.pathname)).toEqual([
      `/v1/collections/models/documents/${cloneId}`,
      `/v1/collections/models/documents/${cloneId}`,
    ]);
    expect(writes[1].url.search).toBe('?revision=3');
    expect(writes[1].body).toBeNull();
    expect(writes[0].body).toMatchObject({
      revision: 3,
      locale: 'en',
      data: { title: 'Unpublished marker' },
    });
  } finally {
    await admin.close();
  }
});
