import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { usePaymentWindow } from '../use-payment-window';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-17T00:00:00Z'));
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
});

test('regression: an expired payment window stops ticking and notifies only once', async () => {
  const expired = vi.fn();
  const deadline = new Date(Date.now() + 2000).toISOString();
  const view = renderHook(() => usePaymentWindow(deadline, expired));
  expect(view.result.current).toBe(2);
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(view.result.current).toBe(0);
  expect(expired).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
  act(() => {
    window.dispatchEvent(new Event('focus'));
  });
  expect(expired).toHaveBeenCalledTimes(1);
});

test('regression: a hidden payment window releases its timer and catches expiration on return', async () => {
  const visibility = vi.spyOn(document, 'visibilityState', 'get');
  const expired = vi.fn();
  const deadline = new Date(Date.now() + 10000).toISOString();
  const view = renderHook(() => usePaymentWindow(deadline, expired));
  visibility.mockReturnValue('hidden');
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(vi.getTimerCount()).toBe(0);
  await act(() => vi.advanceTimersByTimeAsync(11000));
  visibility.mockReturnValue('visible');
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(view.result.current).toBe(0);
  expect(expired).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

test('a payment window resumes while visible and cleans up a replaced deadline and unmount', async () => {
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  const expired = vi.fn();
  const view = renderHook(({ deadline }) => usePaymentWindow(deadline, expired), {
    initialProps: { deadline: new Date(Date.now() + 10000).toISOString() },
    reactStrictMode: true,
  });
  expect(vi.getTimerCount()).toBe(0);
  visibility.mockReturnValue('visible');
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(view.result.current).toBe(9);
  view.rerender({ deadline: new Date(Date.now() + 20000).toISOString() });
  expect(vi.getTimerCount()).toBe(1);
  view.unmount();
  expect(vi.getTimerCount()).toBe(0);
  await act(() => vi.advanceTimersByTimeAsync(30000));
  expect(expired).not.toHaveBeenCalled();
});

test('regression: fractional payment deadlines update at the visible second boundary', async () => {
  const deadline = new Date(Date.now() + 2250).toISOString();
  const expired = vi.fn();
  const view = renderHook(() => usePaymentWindow(deadline, expired));
  expect(view.result.current).toBe(3);
  await act(() => vi.advanceTimersByTimeAsync(250));
  expect(view.result.current).toBe(2);
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(view.result.current).toBe(0);
  expect(expired).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

test('regression: refocusing within the same countdown second does not cause another render', async () => {
  const deadline = new Date(Date.now() + 10000).toISOString();
  const probe = vi.fn(() => usePaymentWindow(deadline));
  renderHook(probe);
  const renders = probe.mock.calls.length;
  await act(() => vi.advanceTimersByTimeAsync(50));
  act(() => {
    window.dispatchEvent(new Event('focus'));
  });
  expect(probe.mock.calls.length - renders).toBe(0);
});

test('the countdown invokes the latest expiry callback without an independent expiration observer', async () => {
  const deadline = new Date(Date.now() + 2250).toISOString();
  const first = vi.fn();
  const latest = vi.fn();
  const probe = vi.fn(({ onExpire }: { onExpire: () => void }) =>
    usePaymentWindow(deadline, onExpire),
  );
  const view = renderHook(probe, { initialProps: { onExpire: first } });
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(view.result.current).toBe(1);
  expect(first).not.toHaveBeenCalled();
  view.rerender({ onExpire: latest });
  await act(() => vi.advanceTimersByTimeAsync(250));
  expect(view.result.current).toBe(0);
  expect(first).not.toHaveBeenCalled();
  expect(latest).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

test('StrictMode effect replay cannot notify the same already expired deadline twice', () => {
  const expired = vi.fn();
  const deadline = new Date(Date.now() - 1).toISOString();
  const view = renderHook(() => usePaymentWindow(deadline, expired), { reactStrictMode: true });
  expect(view.result.current).toBe(0);
  expect(expired).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

test('an invalid payment deadline cannot start a zero-delay scheduling loop', () => {
  const expired = vi.fn();
  const view = renderHook(() => usePaymentWindow('invalid', expired));
  expect(view.result.current).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
  expect(expired).not.toHaveBeenCalled();
});

test('regression: a clock rollback cannot freeze the visible payment countdown', async () => {
  const started = Date.now();
  const deadline = new Date(started + 10000).toISOString();
  const expired = vi.fn();
  const view = renderHook(() => usePaymentWindow(deadline, expired));
  expect(view.result.current).toBe(10);
  vi.setSystemTime(started - 5000);
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(view.result.current).toBe(14);
  expect(expired).not.toHaveBeenCalled();
  view.unmount();
  expect(vi.getTimerCount()).toBe(0);
});
