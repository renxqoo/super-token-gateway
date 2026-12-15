import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { useDebouncedValue } from '../use-debounced-value';

beforeEach(() => vi.useFakeTimers());

test('continuous typing commits only the final value after the quiet period', async () => {
  const view = renderHook(({ value }) => useDebouncedValue(value, 300), {
    initialProps: { value: 'A' },
    reactStrictMode: true,
  });
  await act(() => vi.advanceTimersByTimeAsync(200));
  view.rerender({ value: 'B' });
  await act(() => vi.advanceTimersByTimeAsync(299));
  expect(view.result.current.ready).toBe(false);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(view.result.current).toEqual({ value: 'B', ready: true });
});

test('returning to an old committed value cannot reuse its previous readiness', async () => {
  const view = renderHook(({ value }) => useDebouncedValue(value, 300), {
    initialProps: { value: 'A' },
  });
  await act(() => vi.advanceTimersByTimeAsync(300));
  view.rerender({ value: 'B' });
  view.rerender({ value: 'A' });
  expect(view.result.current.ready).toBe(false);
  await act(() => vi.advanceTimersByTimeAsync(299));
  expect(view.result.current.ready).toBe(false);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(view.result.current).toEqual({ value: 'A', ready: true });
});

test('disabling and unmounting discard pending values and release all timers', async () => {
  const view = renderHook(({ enabled }) => useDebouncedValue('value', 300, enabled), {
    initialProps: { enabled: true },
  });
  view.rerender({ enabled: false });
  expect(vi.getTimerCount()).toBe(0);
  await act(() => vi.advanceTimersByTimeAsync(300));
  expect(view.result.current.ready).toBe(false);
  view.rerender({ enabled: true });
  expect(view.result.current.ready).toBe(false);
  view.unmount();
  expect(vi.getTimerCount()).toBe(0);
});

test('unchanged input keeps its deadline while a changed delay starts a new quiet period', async () => {
  const view = renderHook(({ wait }) => useDebouncedValue('value', wait), {
    initialProps: { wait: 300 },
  });
  await act(() => vi.advanceTimersByTimeAsync(200));
  view.rerender({ wait: 300 });
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(view.result.current.ready).toBe(true);
  view.rerender({ wait: 100 });
  expect(view.result.current.ready).toBe(false);
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(view.result.current.ready).toBe(true);
});
