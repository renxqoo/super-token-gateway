import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { usePreviewAmount } from '../use-preview-input';

beforeEach(() => vi.useFakeTimers());

test('StrictMode cleanup does not suppress a restored custom amount preview', async () => {
  const boundary = {};
  const view = renderHook(
    ({ value }) => usePreviewAmount({ value, raw: value, boundary, mode: 'custom', active: true }),
    {
      initialProps: { value: '2000' },
      reactStrictMode: true,
    },
  );
  await act(() => vi.advanceTimersByTimeAsync(300));
  expect(view.result.current.ready).toBe(true);
  view.rerender({ value: '3000' });
  expect(view.result.current.ready).toBe(false);
  await act(() => vi.advanceTimersByTimeAsync(300));
  expect(view.result.current.ready).toBe(true);
  view.unmount();
  expect(vi.getTimerCount()).toBe(0);
});
