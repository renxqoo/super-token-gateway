import { beforeEach, expect, test, vi } from 'vitest';
import { createDeadline, delay, runAbortable } from '../async';

beforeEach(() => vi.useFakeTimers());

test('a deadline aborts a non-cooperative operation and releases its wait', async () => {
  const deadline = createDeadline(100);
  const result = runAbortable(deadline.signal, () => new Promise<string>(() => {}));
  const failed = expect(result).rejects.toMatchObject({ name: 'TimeoutError' });
  await vi.advanceTimersByTimeAsync(100);
  await failed;
  deadline.dispose();
  expect(vi.getTimerCount()).toBe(0);
});

test('caller cancellation preserves its reason and cancels the pending deadline', async () => {
  const caller = new AbortController();
  const deadline = createDeadline(1000, { signal: caller.signal });
  const reason = new Error('owner changed');
  const result = runAbortable(deadline.signal, () => new Promise<string>(() => {}));
  const failed = expect(result).rejects.toBe(reason);
  caller.abort(reason);
  await failed;
  expect(vi.getTimerCount()).toBe(0);
  deadline.dispose();
});

test('completed operations release their deadline and do not retain caller subscriptions', async () => {
  const caller = new AbortController();
  const remove = vi.spyOn(caller.signal, 'removeEventListener');
  const deadline = createDeadline(1000, { signal: caller.signal });
  await expect(runAbortable(deadline.signal, () => Promise.resolve('ready'))).resolves.toBe(
    'ready',
  );
  deadline.dispose();
  deadline.dispose();
  expect(vi.getTimerCount()).toBe(0);
  expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
});

test('an already cancelled operation cannot start work or allocate a deadline timer', async () => {
  const reason = new Error('left');
  const deadline = createDeadline(1000, { signal: AbortSignal.abort(reason) });
  const read = vi.fn().mockResolvedValue('late');
  await expect(runAbortable(deadline.signal, read)).rejects.toBe(reason);
  expect(read).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
  deadline.dispose();
});

test('synchronous operation failures and cancellation during completion remove wait listeners', async () => {
  const controller = new AbortController();
  const remove = vi.spyOn(controller.signal, 'removeEventListener');
  const failure = new Error('failed');
  await expect(
    runAbortable(controller.signal, () => {
      throw failure;
    }),
  ).rejects.toBe(failure);
  expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
  await expect(
    runAbortable(controller.signal, () => {
      controller.abort(failure);
      return Promise.resolve('late');
    }),
  ).rejects.toBe(failure);
});

test('a cancelled delay rejects with the original reason without waiting or leaking a timer', async () => {
  const controller = new AbortController();
  const reason = new Error('cancelled');
  const failed = expect(delay(3000, controller.signal)).rejects.toBe(reason);
  controller.abort(reason);
  await failed;
  expect(vi.getTimerCount()).toBe(0);
  await expect(delay(1000, controller.signal)).rejects.toBe(reason);
  expect(vi.getTimerCount()).toBe(0);
});

test('a delay waits its full duration and releases cancellation listeners on completion', async () => {
  const controller = new AbortController();
  const completed = vi.fn();
  const result = delay(250, controller.signal).then(completed);
  await vi.advanceTimersByTimeAsync(249);
  expect(completed).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await result;
  expect(completed).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});
