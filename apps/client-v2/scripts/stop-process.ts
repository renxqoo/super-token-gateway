import type { ChildProcess } from 'node:child_process';
import { assertPortAvailable } from './assert-port-available';

export async function stopProcess(
  server: ChildProcess,
  exited: Promise<number | null>,
  { port, mode }: { port: number; mode: 'development' | 'production' },
) {
  if (server.exitCode !== null || server.signalCode !== null || !server.kill('SIGTERM'))
    throw new Error(`${mode} server exited before shutdown`);
  const deadline = setTimeout(() => server.kill('SIGKILL'), 5000);
  const status = await exited.finally(() => clearTimeout(deadline));
  const expected = mode === 'development' ? 0 : 143;
  if (status !== expected) throw new Error(`${mode} shutdown failed: ${status}`);
  await assertPortAvailable(port);
  process.stdout.write(`${mode}: process exited ${status}; port ${port} released\n`);
}
