import { beforeEach, expect, test, vi } from 'vitest';
import { POST as upload } from '../route';
import { POST as download } from '../[id]/content/route';
import { runNextAuthenticatedRequest } from '../../../../../../modules/auth/server';

const attachmentId = '00000000-0000-4000-8000-000000000002';
const uploaded = {
  id: attachmentId,
  mime_type: 'image/png',
  size_bytes: 4,
  content_url: `/oneaster/v1/support/attachments/${attachmentId}/content`,
  expires_at: '2026-11-06T08:00:00.000Z',
};

vi.mock('../../../../../../modules/auth/server', () => ({ runNextAuthenticatedRequest: vi.fn() }));
const issuers = [
  'https://127.0.0.1:9443/gateway-test',
  'https://api.oneaster.test',
  'https://api.oneaster.test/custom-path',
];
const [defaultIssuer] = issuers;
const access = {
  user: { id: '6', issuer: defaultIssuer, username: 'reader', displayName: 'Reader' },
  accessToken: 'native-private',
  upstreamUrl: defaultIssuer,
  timeoutMs: 1000,
};
const ownerHeaders = {
  'X-OneAster-Owner': '6',
  'X-OneAster-Issuer': defaultIssuer,
  Origin: 'https://oneaster.test',
};
beforeEach(() => {
  vi.mocked(runNextAuthenticatedRequest).mockImplementation((operation) => operation(access));
});
test.each(issuers)('URL issuer %s can upload through the real support route', async (issuer) => {
  vi.mocked(runNextAuthenticatedRequest).mockImplementation((operation) =>
    operation({ ...access, upstreamUrl: issuer, user: { ...access.user, issuer } }),
  );
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json({ data: uploaded }, { status: 201 }));
  vi.stubGlobal('fetch', fetcher);
  const request = new Request('https://oneaster.test/api/console/support/attachments', {
    method: 'POST',
    headers: { ...ownerHeaders, 'X-OneAster-Issuer': issuer, 'Content-Type': 'image/png' },
    body: new Uint8Array([137, 80, 78, 71]),
  });
  request.headers.set('Origin', 'https://oneaster.test');
  const response = await upload(request);
  expect(response.status).toBe(201);
  expect(await response.json()).toMatchObject({ ok: true, data: { id: attachmentId } });
  expect(runNextAuthenticatedRequest).toHaveBeenCalledWith(expect.any(Function), true);
  const sentHeaders = new Headers(fetcher.mock.calls[0][1]?.headers);
  expect(sentHeaders.get('authorization')).toBe('Bearer native-private');
  expect(sentHeaders.get('origin')).toBe('https://oneaster.test');
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  vi.unstubAllGlobals();
});
test.each(issuers)(
  'URL issuer %s can fetch private bytes only for the matching account',
  async (issuer) => {
    vi.mocked(runNextAuthenticatedRequest).mockImplementation((operation) =>
      operation({ ...access, upstreamUrl: issuer, user: { ...access.user, issuer } }),
    );
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(new Uint8Array([137, 80]), { headers: { 'Content-Type': 'image/png' } }),
      );
    vi.stubGlobal('fetch', fetcher);
    const make = (owner: string) =>
      new Request(`https://oneaster.test/api/console/support/attachments/${attachmentId}/content`, {
        method: 'POST',
        headers: { ...ownerHeaders, 'X-OneAster-Owner': owner, 'X-OneAster-Issuer': issuer },
      });
    const response = await download(make('6'), { params: Promise.resolve({ id: attachmentId }) });
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([137, 80]));
    expect(response.headers.get('content-disposition')).toContain(attachmentId);
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    const rejected = await download(make('9'), { params: Promise.resolve({ id: attachmentId }) });
    expect(rejected.status).toBe(403);
    expect(await rejected.json()).toMatchObject({ error: { kind: 'session-changed' } });
    expect(fetcher).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  },
);
