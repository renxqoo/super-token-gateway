import { beforeEach, expect, test, vi } from 'vitest';
import { ContentReadError, readPublicEnvelope } from '../../../lib/content/server';
import { publishedAgreements } from '../testing';
import { readAgreement } from '../server';

vi.mock('../../../lib/content/server', async (original) => ({
  ...(await original<object>()),
  readPublicEnvelope: vi.fn(),
}));
beforeEach(() => {
  vi.mocked(readPublicEnvelope).mockReset();
});
test('an English-only read forwards request cancellation and parses the published snapshot', async () => {
  const [agreement] = publishedAgreements();
  if (!agreement) throw new Error('Missing agreement');
  vi.mocked(readPublicEnvelope).mockResolvedValue({
    contractVersion: 'oneaster-public.v3',
    locale: 'en',
    revision: 'a'.repeat(64),
    data: { agreement },
  });
  const { signal } = new AbortController();
  expect(await readAgreement('cookie', signal)).toMatchObject({
    title: 'Cookie Policy',
    lastUpdated: '2026-11-09',
  });
  expect(readPublicEnvelope).toHaveBeenCalledExactlyOnceWith(
    '/v1/public/agreements/cookie',
    { locale: 'en' },
    signal,
  );
});
test.each(['../private', 'UPPER', 'a'.repeat(121)])(
  'unsafe agreement slug %s never reaches the upstream',
  async (slug) => {
    await expect(readAgreement(slug)).rejects.toMatchObject({ reason: 'not-found' });
    expect(readPublicEnvelope).not.toHaveBeenCalled();
  },
);
test.each(['not-found', 'unavailable', 'invalid-response', 'rejected', 'configuration'] as const)(
  'upstream %s remains distinct on the English source request',
  async (reason) => {
    vi.mocked(readPublicEnvelope).mockRejectedValue(new ContentReadError(reason));
    await expect(readAgreement('terms')).rejects.toMatchObject({ reason });
    expect(readPublicEnvelope).toHaveBeenCalledTimes(1);
    expect(vi.mocked(readPublicEnvelope).mock.calls[0]?.slice(0, 2)).toEqual([
      '/v1/public/agreements/terms',
      { locale: 'en' },
    ]);
  },
);
