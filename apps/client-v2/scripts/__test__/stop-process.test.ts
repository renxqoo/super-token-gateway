import { ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { expect, test, vi } from 'vitest';
import { stopProcess } from '../stop-process';

test('B-SMOKE-1 a server that already exited successfully cannot masquerade as graceful shutdown', async () => {
  const server = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore' });
  await once(server, 'exit');
  expect(server.exitCode).toBe(0);
  await expect(
    stopProcess(server, Promise.resolve(0), { port: 0, mode: 'production' }),
  ).rejects.toThrow('server exited before shutdown');
});

test('regression: a failed exit observation cannot leave a delayed force-kill task behind', async () => {
  vi.useFakeTimers();
  const server = new ChildProcess();
  const kill = vi.spyOn(server, 'kill').mockReturnValue(true);
  const failure = new Error('Exit observation failed');
  await expect(
    stopProcess(server, Promise.reject(failure), { port: 0, mode: 'production' }),
  ).rejects.toBe(failure);
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(5000);
  expect(kill).toHaveBeenCalledExactlyOnceWith('SIGTERM');
});
