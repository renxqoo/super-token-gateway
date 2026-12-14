import { beforeEach, expect, test, vi } from 'vitest';
import { scheduleDeadline } from '../schedule-deadline';

beforeEach(() => vi.useFakeTimers());

test('a deadline fires once at expiry and cancellation prevents a future callback', async () => {
  const expired = vi.fn();
  const stop = scheduleDeadline(Date.now() + 100, expired);
  await vi.advanceTimersByTimeAsync(99);
  expect(expired).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(expired).toHaveBeenCalledOnce();
  stop();
  const cancel = scheduleDeadline(Date.now() + 100, expired);
  cancel();
  await vi.advanceTimersByTimeAsync(100);
  expect(expired).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

test('a deadline beyond the timer limit does not fire at its truncated wakeup', async () => {
  const expired = vi.fn();
  scheduleDeadline(Date.now() + 2147483647 + 5000, expired);
  await vi.advanceTimersByTimeAsync(2147483647);
  expect(expired).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(5000);
  expect(expired).toHaveBeenCalledOnce();
});

test('a wall-clock rollback reschedules expiry without premature notification', async () => {
  const started = Date.now();
  const expired = vi.fn();
  scheduleDeadline(started + 1000, expired);
  vi.setSystemTime(started - 5000);
  await vi.advanceTimersByTimeAsync(1000);
  expect(expired).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(5000);
  expect(expired).toHaveBeenCalledOnce();
});

test('already expired and invalid deadlines never start a scheduling loop', () => {
  const expired = vi.fn();
  scheduleDeadline(Date.now() - 1, expired);
  scheduleDeadline(NaN, expired);
  expect(expired).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});
