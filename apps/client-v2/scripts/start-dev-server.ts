import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { assertPortAvailable } from './assert-port-available';
import { waitForHttp } from './wait-for-http';
import { startDevProxy } from './start-dev-proxy';

const origin = new URL(process.env.ONEASTER_APP_ORIGIN ?? 'http://127.0.0.1:9090');
const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname);
if (
  origin.username ||
  origin.password ||
  origin.search ||
  origin.hash ||
  origin.pathname !== '/' ||
  (origin.protocol !== 'https:' && (origin.protocol !== 'http:' || !loopback))
)
  throw new Error('Development authentication requires a loopback HTTP origin or an HTTPS origin.');
const clientIpHeader = process.env.ONEASTER_CLIENT_IP_HEADER ?? 'x-oneaster-client-ip';
if (!/^x-[a-z0-9-]+$/i.test(clientIpHeader))
  throw new Error('The development client IP header must be an x- prefixed header name.');
if (
  origin.protocol === 'https:' &&
  (!process.env.ONEASTER_DEV_TLS_KEY || !process.env.ONEASTER_DEV_TLS_CERT)
)
  throw new Error('HTTPS development requires ONEASTER_DEV_TLS_KEY and ONEASTER_DEV_TLS_CERT.');
const tls =
  origin.protocol === 'https:'
    ? {
        key: readFileSync(process.env.ONEASTER_DEV_TLS_KEY ?? ''),
        cert: readFileSync(process.env.ONEASTER_DEV_TLS_CERT ?? ''),
      }
    : undefined;
if (origin.port !== '9090') throw new Error('Development origin must use port 9090.');
const nextHostname = '::1';
const nextPort = await assertPortAvailable(9090, nextHostname);
const server = spawn(
  process.execPath,
  [
    'node_modules/next/dist/bin/next',
    'dev',
    '--hostname',
    nextHostname,
    '--port',
    String(nextPort),
  ],
  {
    env: {
      ...process.env,
      ONEASTER_APP_ORIGIN: origin.origin,
      ONEASTER_CLIENT_IP_HEADER: clientIpHeader,
    },
    stdio: 'inherit',
  },
);
const exited = new Promise<number | null>((resolve, reject) => {
  server.once('error', reject);
  server.once('exit', resolve);
});
let proxy: Awaited<ReturnType<typeof startDevProxy>> | undefined;
let closing: Promise<void> | undefined;
function shutdown() {
  closing ??= (async () => {
    try {
      await proxy?.close();
    } finally {
      if (server.exitCode === null && server.signalCode === null) {
        const timeout = setTimeout(() => server.kill('SIGKILL'), 5000);
        server.kill('SIGTERM');
        try {
          await exited;
        } finally {
          clearTimeout(timeout);
        }
      }
      await assertPortAvailable(nextPort, nextHostname);
    }
  })();
  return closing;
}
function terminate() {
  void shutdown()
    .then(() => process.exit(0))
    .catch(() => process.exit(1));
}
process.once('SIGINT', terminate);
process.once('SIGTERM', terminate);
void exited
  .then(async (code) => {
    if (closing) return null;
    await shutdown();
    return process.exit(code === 0 ? 1 : (code ?? 1));
  })
  .catch(() => {
    void shutdown().then(
      () => process.exit(1),
      () => process.exit(1),
    );
  });
try {
  await waitForHttp(`http://[${nextHostname}]:${nextPort}/favicon.svg`, server);
  proxy = await startDevProxy({ origin, nextPort, nextHostname, clientIpHeader, tls });
  process.stdout.write(`OneAster development: ${origin.origin}\n`);
} catch (error) {
  await shutdown();
  throw error;
}
