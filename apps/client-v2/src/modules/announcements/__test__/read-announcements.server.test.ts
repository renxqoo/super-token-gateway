import { expect, test, vi } from 'vitest';
import { ContentReadError, readPublicEnvelope } from '../../../lib/content/server';
import { getAnnouncements, getAnnouncementSnapshot, parseAnnouncementFeed } from '../server';

vi.mock('../../../lib/content/server', async (original) => ({
  ...(await original<object>()),
  readPublicEnvelope: vi.fn(),
}));

function item(overrides: Record<string, unknown> = {}) {
  return {
    id: 'notice-1',
    versionId: 'version-1',
    updatedAt: '2026-11-10T00:00:00.000Z',
    message: 'Scheduled maintenance',
    icon: 'info',
    theme: 'brand',
    link: null,
    endsAt: null,
    ...overrides,
  };
}

test('empty announcements preserve the future boundary without revealing future content', () => {
  expect(
    parseAnnouncementFeed({ announcements: [], nextChangeAt: '2026-11-12T08:00:00Z' }),
  ).toEqual({ announcements: [], nextChangeAt: '2026-11-12T08:00:00Z' });
});

test('published ordering and safe CTA are retained', () => {
  const feed = parseAnnouncementFeed({
    announcements: [
      item({
        id: 'second',
        link: { kind: 'external', label: 'Status', url: 'https://status.oneaster.test' },
      }),
      item({ id: 'first' }),
    ],
    nextChangeAt: null,
  });
  expect(feed.announcements.map((notice) => notice.id)).toEqual(['second', 'first']);
  expect(feed.announcements[0]?.link).toEqual({
    kind: 'external',
    label: 'Status',
    url: 'https://status.oneaster.test',
  });
});

test('legal uppercase HTTPS links do not hide published announcements as an invalid response', async () => {
  vi.mocked(readPublicEnvelope).mockResolvedValue({
    contractVersion: 'oneaster-public.v3',
    locale: 'en',
    revision: 'a'.repeat(64),
    data: {
      announcements: [
        item({ link: { kind: 'external', label: 'Offer', url: 'HTTPS://example.test/offer' } }),
      ],
      nextChangeAt: null,
    },
  });
  await expect(getAnnouncements('en')).resolves.toMatchObject({
    announcements: [{ link: { kind: 'external', url: 'HTTPS://example.test/offer' } }],
  });
});

test.each([
  { message: ' ' },
  { message: 'x'.repeat(301) },
  { icon: 'custom' },
  { theme: 'red' },
  { endsAt: '2026-02-30T00:00:00Z' },
  { updatedAt: null },
  { endsAt: '2026-11-12T08:00:00+08:00' },
  { link: { kind: 'external', label: 'Unsafe', url: 'http://oneaster.test' } },
  { link: { kind: 'internal', label: 'Unsafe', path: '//outside.test' } },
])('malformed announcement fields are rejected: %j', (overrides) => {
  expect(() =>
    parseAnnouncementFeed({ announcements: [item(overrides)], nextChangeAt: null }),
  ).toThrow();
});

test('duplicate IDs and invalid future boundaries cannot produce an ambiguous feed', () => {
  expect(() =>
    parseAnnouncementFeed({ announcements: [item(), item()], nextChangeAt: null }),
  ).toThrow();
  expect(() => parseAnnouncementFeed({ announcements: [], nextChangeAt: 'tomorrow' })).toThrow();
});

test('the fixed public endpoint receives the requested locale and cancellation signal', async () => {
  vi.mocked(readPublicEnvelope).mockResolvedValue({
    contractVersion: 'oneaster-public.v3',
    locale: 'ar',
    revision: 'a'.repeat(64),
    data: { announcements: [], nextChangeAt: null },
  });
  const controller = new AbortController();
  await expect(getAnnouncements('ar', controller.signal)).resolves.toEqual({
    announcements: [],
    nextChangeAt: null,
  });
  expect(readPublicEnvelope).toHaveBeenCalledWith(
    '/v1/public/announcements',
    { locale: 'ar' },
    controller.signal,
  );
  await expect(getAnnouncements('bad_locale')).rejects.toThrow();
});

test('server announcement failure yields an absent snapshot without replacing the primary page', async () => {
  vi.mocked(readPublicEnvelope).mockRejectedValue(new ContentReadError('unavailable'));
  const snapshot = await getAnnouncementSnapshot('en');
  expect(snapshot.feed).toBeNull();
  expect(Number.isFinite(snapshot.now)).toBe(true);
});
