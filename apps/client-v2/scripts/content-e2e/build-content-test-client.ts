import { spawn, type ChildProcess } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

interface TestProcessOptions {
  environment: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  graceMilliseconds?: number;
}

export async function buildContentTestClient(environment: NodeJS.ProcessEnv, signal?: AbortSignal) {
  const status = await runContentTestProcess(['run', 'build'], { environment, signal });
  if (status !== 0) throw new Error(`Content browser test build failed: ${status}`);
}

export async function runContentTestProcess(
  arguments_: string[],
  { environment, signal, graceMilliseconds = 1000 }: TestProcessOptions,
) {
  signal?.throwIfAborted();
  const lifetime = processLifetime(signal, graceMilliseconds);
  let status = 1;
  let failure: unknown;
  try {
    signal?.throwIfAborted();
    const child = spawn(process.execPath, arguments_, {
      env: environment,
      stdio: 'inherit',
      detached: true,
    });
    lifetime.track(child);
    status = (await exitStatus(child)) ?? 1;
    signal?.throwIfAborted();
    if (child.pid && !(await waitForGroupExit(child.pid, 500)))
      throw new Error('Test process exited before its children');
  } catch (error) {
    failure = error;
  } finally {
    try {
      await lifetime.close();
    } catch (error) {
      failure = failure
        ? new AggregateError([failure, error], 'Test process cleanup failed')
        : error;
    }
  }
  if (failure) throw failure;
  return status;
}

function exitStatus(child: ChildProcess) {
  return new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', resolve);
  });
}

function processLifetime(signal: AbortSignal | undefined, graceMilliseconds: number) {
  let child: ChildProcess | undefined;
  let stopping: Promise<unknown> | undefined;
  const abort = () => {
    if (child?.pid && !stopping)
      stopping = terminateGroup(child.pid, graceMilliseconds).then(
        () => null,
        (error: unknown) => error,
      );
  };
  signal?.addEventListener('abort', abort, { once: true });
  return {
    track(process: ChildProcess) {
      child = process;
      if (signal?.aborted) abort();
    },
    async close() {
      signal?.removeEventListener('abort', abort);
      if (stopping) {
        const error = await stopping;
        if (error) throw error;
      } else if (child?.pid && groupAlive(child.pid)) {
        await terminateGroup(child.pid, graceMilliseconds);
      }
    },
  };
}

function signalGroup(pid: number, signal: NodeJS.Signals) {
  try {
    process.kill(process.platform === 'win32' ? pid : -pid, signal);
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) throw error;
  }
}

function groupAlive(pid: number) {
  try {
    process.kill(process.platform === 'win32' ? pid : -pid, 0);
    return true;
  } catch (error) {
    if (error instanceof Error && 'code' in error) {
      if (error.code === 'ESRCH') return false;
      if (error.code === 'EPERM') return true;
    }
    throw error;
  }
}

async function waitForGroupExit(pid: number, milliseconds: number) {
  const deadline = Date.now() + milliseconds;
  while (groupAlive(pid)) {
    if (Date.now() >= deadline) return false;
    await delay(20);
  }
  return true;
}

async function terminateGroup(pid: number, graceMilliseconds: number) {
  signalGroup(pid, 'SIGTERM');
  if (await waitForGroupExit(pid, graceMilliseconds)) return;
  signalGroup(pid, 'SIGKILL');
  if (!(await waitForGroupExit(pid, 1000))) throw new Error('Test process group did not exit');
}
