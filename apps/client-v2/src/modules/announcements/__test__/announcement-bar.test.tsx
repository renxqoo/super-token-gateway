import { act, fireEvent, render, screen } from '@testing-library/react';
import { Profiler, type ReactNode } from 'react';
import { useLocale } from 'next-intl';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { TestLocaleProvider } from '../../../i18n/testing/locale-provider';
import { AnnouncementBar, type AnnouncementFeed, type PublicAnnouncement } from '../index';

const state = vi.hoisted(() => ({
  pathname: '/en',
  query: '',
  authenticated: false,
  reduced: false,
}));
vi.mock('next/navigation', () => ({
  usePathname: () => state.pathname,
  useSearchParams: () => new URLSearchParams(state.query),
}));
vi.mock('../../auth/session', () => ({ useAuth: () => ({ isLogin: state.authenticated }) }));
vi.mock('../../../lib/navigation', () => ({
  Link: ({ href, children, ...props }: { href: string; children: ReactNode }) => {
    const locale = useLocale();
    return (
      <a {...props} href={`/${locale}${href}`}>
        {children}
      </a>
    );
  },
}));

const first: PublicAnnouncement = {
  id: 'first',
  versionId: 'v1',
  updatedAt: '2026-11-10T00:00:00Z',
  message: 'Maintenance tonight',
  icon: 'megaphone',
  theme: 'brand',
  link: null,
  endsAt: null,
};
const second: PublicAnnouncement = {
  ...first,
  id: 'second',
  message: 'New models available',
  icon: 'gift',
  theme: 'dark',
};
const feed: AnnouncementFeed = { announcements: [first, second], nextChangeAt: null };
let current: AnnouncementFeed;
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;
let motion: EventTarget;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-10T01:00:00Z'));
  Object.assign(state, { pathname: '/en', query: '', authenticated: false, reduced: false });
  current = feed;
  motion = new EventTarget();
  vi.stubGlobal('matchMedia', () => Object.assign(motion, { matches: state.reduced }));
  fetcher = vi.fn<typeof fetch>(() => Promise.resolve(Response.json(current)));
  vi.stubGlobal('fetch', fetcher);
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function view(initial: AnnouncementFeed | null = feed, locale: 'en' | 'ar' = 'en') {
  return (
    <TestLocaleProvider key={locale} initialLocale={locale}>
      <AnnouncementBar initial={{ feed: initial, now: Date.now() }} />
    </TestLocaleProvider>
  );
}
async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}
async function advance(milliseconds: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds);
  });
}

test('regression: pausing and resuming rotation does not rerender unchanged announcement content', async () => {
  const committed = vi.fn();
  render(
    <Profiler id="announcements" onRender={committed}>
      {view()}
    </Profiler>,
  );
  await settle();
  const renders = committed.mock.calls.length;
  const band = screen.getByRole('complementary');
  fireEvent.mouseEnter(band);
  fireEvent.mouseLeave(band);
  expect(committed.mock.calls.length - renders).toBe(0);
});

test('rotation pauses for hover and keyboard focus and resumes a full reading interval afterward', async () => {
  render(view());
  await settle();
  await advance(6000);
  expect(screen.getByText(second.message)).toBeVisible();
  const band = screen.getByRole('complementary');
  fireEvent.mouseEnter(band);
  await advance(12000);
  expect(screen.getByText(second.message)).toBeVisible();
  fireEvent.mouseLeave(band);
  await advance(5999);
  expect(screen.getByText(second.message)).toBeVisible();
  await advance(1);
  expect(screen.getByText(first.message)).toBeVisible();
  const next = screen.getByRole('button', { name: 'Next announcement' });
  const close = screen.getByRole('button', { name: 'Close announcements' });
  fireEvent.focusIn(next);
  fireEvent.focusOut(next, { relatedTarget: close });
  await advance(12000);
  expect(screen.getByText(first.message)).toBeVisible();
  fireEvent.focusOut(close, { relatedTarget: document.body });
  await advance(6000);
  expect(screen.getByText(second.message)).toBeVisible();
});

test('rotation responds directly to motion preference and page visibility changes and cleans up on close', async () => {
  render(view());
  await settle();
  Object.assign(motion, { matches: true });
  motion.dispatchEvent(new Event('change'));
  await advance(12000);
  expect(screen.getByText(first.message)).toBeVisible();
  Object.assign(motion, { matches: false });
  motion.dispatchEvent(new Event('change'));
  await advance(6000);
  expect(screen.getByText(second.message)).toBeVisible();
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  fireEvent(document, new Event('visibilitychange'));
  expect(vi.getTimerCount()).toBe(0);
  await advance(12000);
  expect(screen.getByText(second.message)).toBeVisible();
  visibility.mockReturnValue('visible');
  fireEvent(document, new Event('visibilitychange'));
  await settle();
  await advance(6000);
  expect(screen.getByText(first.message)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Close announcements' }));
  await settle();
  Object.assign(motion, { matches: true });
  motion.dispatchEvent(new Event('change'));
  fireEvent(document, new Event('visibilitychange'));
  expect(vi.getTimerCount()).toBe(0);
  expect(screen.queryByRole('complementary')).toBeNull();
});

test('an empty feed activates a future announcement at the published boundary', async () => {
  current = { announcements: [], nextChangeAt: '2026-11-10T01:00:05Z' };
  render(view(current));
  await settle();
  expect(screen.queryByRole('complementary')).toBeNull();
  current = { announcements: [first], nextChangeAt: null };
  await advance(5000);
  expect(screen.getByText(first.message)).toBeVisible();
});

test('an initially absent feed activates content when its response crosses the start boundary', async () => {
  const pending = Promise.withResolvers<Response>();
  fetcher.mockReturnValueOnce(pending.promise);
  render(view(null));
  await settle();
  await advance(1001);
  current = { announcements: [first], nextChangeAt: null };
  pending.resolve(Response.json({ announcements: [], nextChangeAt: '2026-11-10T01:00:01Z' }));
  await settle();
  expect(screen.getByText(first.message)).toBeVisible();
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test.each(['stale', 'failed'])(
  'a crossed boundary %s reread stops without an infinite retry',
  async (result) => {
    const pending = Promise.withResolvers<Response>();
    fetcher.mockReturnValueOnce(pending.promise);
    const stale = { announcements: [], nextChangeAt: '2026-11-10T01:00:01Z' };
    if (result === 'failed') fetcher.mockRejectedValue(new Error('Offline'));
    else current = stale;
    render(view(null));
    await settle();
    await advance(1001);
    pending.resolve(Response.json(stale));
    await settle();
    await advance(60000);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('complementary')).toBeNull();
  },
);

test('expired content disappears even while refresh is stalled and after it fails', async () => {
  current = {
    announcements: [{ ...first, endsAt: '2026-11-10T01:00:05Z' }],
    nextChangeAt: '2026-11-10T01:00:05Z',
  };
  render(view(current));
  await settle();
  const pending = Promise.withResolvers<Response>();
  fetcher.mockReturnValue(pending.promise);
  await advance(5000);
  expect(screen.queryByText(first.message)).toBeNull();
  act(() => pending.reject(new Error('Offline')));
  await settle();
  expect(screen.queryByRole('complementary')).toBeNull();
  await advance(60000);
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test('an initial stalled refresh cannot keep content visible beyond endsAt', async () => {
  current = { announcements: [{ ...first, endsAt: '2026-11-10T01:00:05Z' }], nextChangeAt: null };
  fetcher.mockImplementation(() => new Promise<Response>(() => {}));
  render(view(current));
  await settle();
  await advance(5000);
  expect(screen.queryByText(first.message)).toBeNull();
});

test('background recovery removes expired content and requests the current publication', async () => {
  current = { announcements: [{ ...first, endsAt: '2026-11-10T01:00:05Z' }], nextChangeAt: null };
  render(view(current));
  await settle();
  vi.setSystemTime(new Date('2026-11-10T02:00:00Z'));
  current = { announcements: [second], nextChangeAt: null };
  fireEvent(document, new Event('visibilitychange'));
  await settle();
  expect(screen.queryByText(first.message)).toBeNull();
  expect(screen.getByText(second.message)).toBeVisible();
});

test('unmount aborts the pending announcement request', async () => {
  fetcher.mockImplementation(() => new Promise<Response>(() => {}));
  const rendered = render(view());
  await settle();
  const signal = fetcher.mock.calls[0]?.[1]?.signal;
  expect(signal?.aborted).toBe(false);
  rendered.unmount();
  expect(signal?.aborted).toBe(true);
});

test('a late response from the previous page cannot replace the new page announcement', async () => {
  const pending = Promise.withResolvers<Response>();
  fetcher.mockReturnValueOnce(pending.promise);
  const rendered = render(view());
  await settle();
  const signal = fetcher.mock.calls[0]?.[1]?.signal;
  current = { announcements: [second], nextChangeAt: null };
  state.query = 'page=2';
  rendered.rerender(view());
  await settle();
  expect(signal?.aborted).toBe(true);
  expect(screen.getByText(second.message)).toBeVisible();
  pending.resolve(Response.json(feed));
  await settle();
  expect(screen.queryByText(first.message)).toBeNull();
  expect(screen.getByText(second.message)).toBeVisible();
});

test('linked announcements include the message and preserve accessible names and secure destinations', async () => {
  current = {
    announcements: [
      { ...first, link: { kind: 'internal', label: 'Keys', path: '/console/keys?kind=all' } },
      {
        ...second,
        link: { kind: 'external', label: 'Status', url: 'https://status.oneaster.test' },
      },
    ],
    nextChangeAt: null,
  };
  render(view(current));
  await settle();
  const keys = screen.getByRole('link', { name: /Maintenance tonight.*Keys/ });
  expect(keys).toContainElement(screen.getByText('Maintenance tonight'));
  expect(keys).toHaveAttribute('href', '/en/login?next=%2Fconsole%2Fkeys%3Fkind%3Dall');
  fireEvent.click(screen.getByRole('button', { name: 'Next announcement' }));
  const status = screen.getByRole('link', { name: /New models available.*Status/ });
  expect(status).toContainElement(screen.getByText('New models available'));
  expect(status).toHaveAttribute('href', 'https://status.oneaster.test');
  expect(status).toHaveAttribute('target', '_blank');
  expect(status).toHaveAttribute('rel', 'noopener noreferrer');
});

test('a published announcement without a destination displays plain text', async () => {
  render(view());
  await settle();
  expect(screen.getByText('Maintenance tonight')).toBeVisible();
  expect(screen.queryByRole('link')).toBeNull();
});

test('a language switch aborts the old read and cannot reveal its late publication', async () => {
  const pending = Promise.withResolvers<Response>();
  fetcher.mockReturnValueOnce(pending.promise);
  const rendered = render(view());
  await settle();
  const signal = fetcher.mock.calls[0][1]?.signal;
  current = { announcements: [second], nextChangeAt: null };
  rendered.rerender(view(current, 'ar'));
  await settle();
  expect(signal?.aborted).toBe(true);
  expect(fetcher.mock.calls[1][0]).toBe('/api/announcements?locale=ar');
  pending.resolve(Response.json(feed));
  await settle();
  expect(screen.queryByText(first.message)).toBeNull();
  expect(screen.getByText(second.message)).toBeVisible();
});

test('malformed fetched publication hides the feed rather than retaining old announcements', async () => {
  fetcher.mockResolvedValue(
    Response.json({ announcements: [{ ...first, endsAt: 'tomorrow' }], nextChangeAt: null }),
  );
  render(view());
  await settle();
  expect(screen.queryByText(first.message)).toBeNull();
  expect(screen.queryByRole('complementary')).toBeNull();
});

test('dismissal aborts a pending announcement read and leaves no background refresh', async () => {
  fetcher.mockImplementation(() => new Promise<Response>(() => {}));
  render(view());
  await settle();
  const signal = fetcher.mock.calls[0][1]?.signal;
  fireEvent.click(screen.getByRole('button', { name: 'Close announcements' }));
  expect(signal?.aborted).toBe(true);
  await advance(60000);
  expect(fetcher).toHaveBeenCalledOnce();
  expect(screen.queryByRole('complementary')).toBeNull();
});

test('an expired announcement in a late response never appears even before the clock effect runs', async () => {
  const pending = Promise.withResolvers<Response>();
  fetcher.mockReturnValueOnce(pending.promise);
  const displayed = vi.fn();
  render(
    <Profiler
      id="announcements"
      onRender={() => {
        if (screen.queryByText(first.message)) displayed();
      }}
    >
      {view(null)}
    </Profiler>,
  );
  await advance(1001);
  pending.resolve(
    Response.json({
      announcements: [{ ...first, endsAt: '2026-11-10T01:00:01Z' }, second],
      nextChangeAt: null,
    }),
  );
  await settle();
  expect(screen.getByText(second.message)).toBeVisible();
  expect(displayed).not.toHaveBeenCalled();
});
