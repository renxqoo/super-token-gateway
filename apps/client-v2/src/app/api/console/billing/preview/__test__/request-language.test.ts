import { afterEach, expect, test, vi } from 'vitest';
import { POST } from '../route';
import { runNextAuthenticatedRequest } from '../../../../../../modules/auth/server';

vi.mock('../../../../../../modules/auth/server', () => ({
  readAuthConfig: () => ({ ok: true, data: { appOrigin: 'https://oneaster.test' } }),
  runNextAuthenticatedRequest: vi.fn(),
}));

afterEach(() => vi.unstubAllGlobals());

test.each(['zh', 'en'])(
  'billing preview forwards the current page language %s to Core',
  async (locale) => {
    vi.mocked(runNextAuthenticatedRequest).mockImplementation((operation) =>
      operation({
        user: {
          id: '5',
          issuer: 'https://core.example',
          username: 'reader',
          displayName: 'Reader',
        },
        accessToken: 'private-access',
        upstreamUrl: 'https://core.example',
        timeoutMs: 1000,
      }),
    );
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ ok: false, error: { code: 'unavailable' } }, { status: 503 }),
      );
    vi.stubGlobal('fetch', fetcher);
    const request = new Request('https://oneaster.test/api/console/billing/preview', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://oneaster.test',
        Referer: `https://oneaster.test/${locale}/console/billing`,
        'Accept-Language': locale,
        'X-OneAster-Owner': '5',
        'X-OneAster-Issuer': 'https://core.example',
      },
      body: JSON.stringify({
        amountUsdCents: '1000',
        payCurrency: 'usdttrc20',
        providers: ['stripe'],
      }),
    });
    request.headers.set('Origin', 'https://oneaster.test');
    const response = await POST(request);
    expect(response.status).toBe(200);
    expect(fetcher).toHaveBeenCalledOnce();
    const [[url, init]] = fetcher.mock.calls;
    expect(new URL(url instanceof Request ? url.url : url.toString()).pathname).toBe(
      '/oneaster/v1/billing/preview',
    );
    expect(new Headers(init?.headers).get('accept-language')).toBe(locale);
  },
);
