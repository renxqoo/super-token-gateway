import { beforeEach, expect, test, vi } from 'vitest';
import { createDeferredPopover } from '../create-deferred-popover';

beforeEach(() => vi.useFakeTimers());

function Component() {
  return null;
}

test('a slow popover module remains loadable without an artificial fifteen-second failure', async () => {
  const pending = Promise.withResolvers<{ default: () => null }>();
  const update = vi.fn();
  const resource = createDeferredPopover({ load: () => pending.promise, update });
  const detach = resource.attach(null);
  resource.load();
  await vi.advanceTimersByTimeAsync(16000);
  expect(update).toHaveBeenLastCalledWith({ Component: null, loading: true, failed: false });
  expect(vi.getTimerCount()).toBe(0);
  pending.resolve({ default: Component });
  await vi.advanceTimersByTimeAsync(0);
  expect(update).toHaveBeenLastCalledWith({ Component, loading: false, failed: false });
  detach();
});

test('real module failures offer retry while detached results cannot update the popover', async () => {
  const pending = Promise.withResolvers<{ default: () => null }>();
  const load = vi
    .fn()
    .mockRejectedValueOnce(new Error('chunk failed'))
    .mockReturnValueOnce(pending.promise);
  const update = vi.fn();
  const resource = createDeferredPopover({ load, update });
  const detach = resource.attach(null);
  resource.load();
  await vi.advanceTimersByTimeAsync(0);
  expect(update).toHaveBeenLastCalledWith({ Component: null, loading: false, failed: true });
  resource.load();
  await vi.advanceTimersByTimeAsync(0);
  expect(load).toHaveBeenCalledTimes(2);
  detach();
  const count = update.mock.calls.length;
  pending.resolve({ default: () => null });
  await vi.advanceTimersByTimeAsync(0);
  expect(update).toHaveBeenCalledTimes(count);
  expect(vi.getTimerCount()).toBe(0);
});
