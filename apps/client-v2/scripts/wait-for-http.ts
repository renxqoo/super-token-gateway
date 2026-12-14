import type { ChildProcess } from 'node:child_process';
import { setTimeout } from 'node:timers/promises';

export async function waitForHttp(url: string, server: ChildProcess) {
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null)
      throw new Error(`Server exited before readiness: ${server.exitCode}`);
    try {
      if ((await fetch(url, { signal: AbortSignal.timeout(1000) })).ok) return;
    } catch {}
    await setTimeout(100);
  }
  throw new Error(`Server readiness timed out: ${url}`);
}
