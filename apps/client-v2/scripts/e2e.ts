import { resolve } from 'node:path';
import { assertPortAvailable } from './assert-port-available';
import { browserTestPlans } from './content-e2e/browser-test-plans';
import { runContentTestProcess } from './content-e2e/build-content-test-client';

const cancellation = new AbortController();
let interrupted = 0;
function terminate(signal: 'SIGTERM' | 'SIGINT') {
  interrupted = signal === 'SIGINT' ? 130 : 143;
  cancellation.abort(new Error(`Browser tests cancelled by ${signal}`));
}
const onTerminate = () => terminate('SIGTERM');
const onInterrupt = () => terminate('SIGINT');
process.once('SIGTERM', onTerminate);
process.once('SIGINT', onInterrupt);

const requested = process.argv.slice(2);
const realService = requested.includes('--real-service');
const plans = browserTestPlans(requested.filter((argument) => argument !== '--real-service'));
async function runBrowser(arguments_: string[], contentPort: number, reuseBuild: boolean) {
  cancellation.signal.throwIfAborted();
  const port = await assertPortAvailable(0);
  try {
    return await runContentTestProcess(['--bun', 'playwright', 'test', ...arguments_], {
      environment: {
        ...process.env,
        ONEASTER_E2E_PORT: String(port),
        ONEASTER_E2E_CONTENT: '1',
        ONEASTER_E2E_CONTENT_PORT: String(contentPort),
        ONEASTER_E2E_REUSE_BUILD: reuseBuild ? '1' : '0',
        NODE_EXTRA_CA_CERTS: resolve('e2e/support/tls/local-test-cert.pem'),
      },
      signal: cancellation.signal,
      graceMilliseconds: 5000,
    });
  } finally {
    await assertPortAvailable(port);
    await assertPortAvailable(contentPort);
  }
}

async function run() {
  if (realService)
    return runContentTestProcess(
      ['--bun', 'playwright', 'test', '--config=playwright.real.config.ts', ...plans[0]],
      {
        environment: {
          ...process.env,
          ONEASTER_REAL_OUTPUT_DIR: resolve(
            process.env.ONEASTER_REAL_OUTPUT_DIR ??
              `output/real-service/${new Date().toISOString().replaceAll(':', '-')}`,
          ),
        },
        signal: cancellation.signal,
        graceMilliseconds: 5000,
      },
    );
  const contentPort = await assertPortAvailable(0);
  for (const [index, args] of plans.entries()) {
    const status = await runBrowser(args, contentPort, index > 0);
    if (status !== 0) return status;
  }
  return 0;
}

try {
  process.exitCode = await run();
} catch (error) {
  if (error !== cancellation.signal.reason) throw error;
  process.exitCode = interrupted;
} finally {
  process.removeListener('SIGTERM', onTerminate);
  process.removeListener('SIGINT', onInterrupt);
}
