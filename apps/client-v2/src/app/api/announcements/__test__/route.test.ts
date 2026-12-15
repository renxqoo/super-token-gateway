import { beforeEach, expect, test, vi } from 'vitest';
import { getAnnouncements } from '../../../../modules/announcements/server';
import { GET } from '../route';

vi.mock('../../../../modules/announcements/server', () => ({ getAnnouncements: vi.fn() }));
beforeEach(() => {
  vi.mocked(getAnnouncements)
    .mockReset()
    .mockResolvedValue({ announcements: [], nextChangeAt: null });
});

test('public refresh forwards cancellation and prevents browser caching', async () => {
  const request = new Request('https://oneaster.test/api/announcements?locale=ar');
  const response = await GET(request);
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.json()).toEqual({ announcements: [], nextChangeAt: null });
  expect(getAnnouncements).toHaveBeenCalledWith('ar', request.signal);
});

test.each(['', '?locale=en&locale=fr', '?locale=en&path=/private', '?locale=bad_locale'])(
  'invalid refresh query is rejected before contacting CMS: %s',
  async (query) => {
    const response = await GET(new Request(`https://oneaster.test/api/announcements${query}`));
    expect(response.status).toBe(400);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(getAnnouncements).not.toHaveBeenCalled();
  },
);

test('upstream failure is not an empty successful publication', async () => {
  vi.mocked(getAnnouncements).mockRejectedValue(new Error('Unavailable'));
  const response = await GET(new Request('https://oneaster.test/api/announcements?locale=en'));
  expect(response.status).toBe(503);
  expect(response.headers.get('cache-control')).toBe('no-store');
});
