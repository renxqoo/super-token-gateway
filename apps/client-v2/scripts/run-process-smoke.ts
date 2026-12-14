import { runContentTestProcess } from './content-e2e/build-content-test-client';

export async function runProcessSmoke(mode: 'development' | 'production') {
  const cancellation = new AbortController();
  const terminate = () => cancellation.abort(new Error(`${mode} browser smoke cancelled`));
  process.once('SIGTERM', terminate);
  process.once('SIGINT', terminate);
  try {
    const status = await runContentTestProcess(
      ['scripts/e2e.ts', 'e2e/docs.spec.ts', 'e2e/native-content.spec.ts', '--grep', 'pilot:'],
      {
        environment: { ...process.env, ONEASTER_E2E_MODE: mode },
        signal: cancellation.signal,
        graceMilliseconds: 5000,
      },
    );
    if (status !== 0) throw new Error(`${mode} browser smoke failed: ${status}`);
  } finally {
    process.removeListener('SIGTERM', terminate);
    process.removeListener('SIGINT', terminate);
  }
}
