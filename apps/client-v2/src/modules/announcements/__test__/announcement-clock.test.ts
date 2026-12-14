import { beforeEach, expect, test, vi } from 'vitest';
import { subscribeAnnouncementClock } from '../announcement-feed-lifecycle';
import type { AnnouncementFeed } from '../announcement-contract';

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
});

function feed(delay: number): AnnouncementFeed {
  return { announcements: [], nextChangeAt: new Date(Date.now() + delay).toISOString() };
}

test('regression: hidden announcements have no pending boundary timer and refresh only on return', async () => {
  const visibility = vi.spyOn(document, 'visibilityState', 'get');
  const publish = vi.fn();
  const refresh = vi.fn();
  const stop = subscribeAnnouncementClock(feed(5000), publish, refresh);
  try {
    visibility.mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10000);
    expect(refresh).not.toHaveBeenCalled();
    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(publish).toHaveBeenLastCalledWith(Date.now());
    expect(refresh).toHaveBeenCalledOnce();
  } finally {
    stop();
  }
});

test('regression: a boundary beyond the timer limit does not refresh at the truncated delay', async () => {
  const refresh = vi.fn();
  const stop = subscribeAnnouncementClock(feed(2147483647 + 5000), vi.fn(), refresh);
  try {
    await vi.advanceTimersByTimeAsync(2147483647);
    expect(refresh).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5000);
    expect(refresh).toHaveBeenCalledOnce();
  } finally {
    stop();
  }
});

test('regression: synchronous disposal during a clock publication cannot restart or refresh it', async () => {
  const refresh = vi.fn();
  const control: { stop?: () => void } = {};
  const stop = subscribeAnnouncementClock(feed(5000), () => control.stop?.(), refresh);
  control.stop = stop;
  try {
    await vi.advanceTimersByTimeAsync(5000);
    expect(vi.getTimerCount()).toBe(0);
    expect(refresh).not.toHaveBeenCalled();
  } finally {
    stop();
  }
});

test('a page initially hidden starts no clock until its visibility event', () => {
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  const refresh = vi.fn();
  const stop = subscribeAnnouncementClock(feed(5000), vi.fn(), refresh);
  try {
    expect(vi.getTimerCount()).toBe(0);
    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(vi.getTimerCount()).toBe(1);
    expect(refresh).toHaveBeenCalledOnce();
  } finally {
    stop();
  }
});

test('a system clock rollback reschedules the boundary without a premature refresh', async () => {
  const started = Date.now();
  const refresh = vi.fn();
  const stop = subscribeAnnouncementClock(feed(5000), vi.fn(), refresh);
  try {
    vi.setSystemTime(started - 10000);
    await vi.advanceTimersByTimeAsync(5000);
    expect(refresh).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10000);
    expect(refresh).toHaveBeenCalledOnce();
  } finally {
    stop();
  }
});
