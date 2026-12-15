import { coreChatTestServiceToken } from './studio-e2e/dispatch-core-chat-upstream';
import { spawn, type ChildProcess } from 'node:child_process';
import { Buffer } from 'node:buffer';
import { resolve as resolvePath } from 'node:path';
import { assertPortAvailable } from './assert-port-available';
import { waitForHttp } from './wait-for-http';
import { stopProcess } from './stop-process';
import { createAuthTestState } from './auth-e2e/create-auth-test-state';
import { readAuthTestTls } from './auth-e2e/read-auth-test-tls';
import { startAuthTestUpstream } from './auth-e2e/start-auth-test-upstream';
import { startAuthTestProxy } from './auth-e2e/start-auth-test-proxy';
import { closeAuthTestServer } from './auth-e2e/listen-auth-test-server';
import {
  createContentTestState,
  startContentTestUpstream,
} from './content-e2e/start-content-test-upstream';
import { buildContentTestClient } from './content-e2e/build-content-test-client';

const cancellation = new AbortController();
let notifyCancellation: () => void = () => {};
const cancelled = new Promise<void>((resolve) => {
  notifyCancellation = resolve;
});
function terminate() {
  cancellation.abort(new Error('Authentication browser harness cancelled'));
  notifyCancellation();
}
process.once('SIGTERM', terminate);
process.once('SIGINT', terminate);

const mode = process.env.ONEASTER_E2E_MODE === 'development' ? 'development' : 'production';
const port = Number(process.env.ONEASTER_E2E_PORT ?? (mode === 'development' ? 4287 : 4291));
let nextPort = 0;
let upstream: Awaited<ReturnType<typeof startAuthTestUpstream>> | undefined;
let content: Awaited<ReturnType<typeof startContentTestUpstream>> | undefined;
let proxy: Awaited<ReturnType<typeof startAuthTestProxy>> | undefined;
let server: ChildProcess | undefined;
let exited: Promise<number | null> | undefined;
let readiness: Promise<void> | undefined;

async function startUpstreams() {
  cancellation.signal.throwIfAborted();
  nextPort = await assertPortAvailable(0);
  cancellation.signal.throwIfAborted();
  const tls = readAuthTestTls();
  const state = createAuthTestState();
  upstream = await startAuthTestUpstream(state, tls.options, `https://127.0.0.1:${port}`);
  cancellation.signal.throwIfAborted();
  state.gatewayBaseURL = `${upstream.origin}/gateway-test`;
  const contentState = createContentTestState();
  content = await startContentTestUpstream(
    contentState,
    tls.options,
    Number(process.env.ONEASTER_E2E_CONTENT_PORT ?? 0),
  );
  cancellation.signal.throwIfAborted();
  const contentEnvironment = {
    ONEASTER_CONTENT_ORIGIN: showcaseProducerOrigin() ?? content.origin,
    ONEASTER_SITE_ORIGIN: process.env.ONEASTER_SITE_ORIGIN ?? 'https://oneaster.test',
  };
  const environment = {
    ...process.env,
    ...contentEnvironment,
    ONEASTER_API_ORIGIN: `${upstream.origin}/gateway-test`,
    ONEASTER_GTM_ID: 'GTM-TEST1234',
    ONEASTER_PUBLIC_API_ORIGIN: 'https://api.oneaster.test',
    ONEASTER_CORE_SERVICE_TOKEN: coreChatTestServiceToken,
    ONEASTER_LOGIN_PROXY_TOKEN: state.loginProxyToken,
    ONEASTER_APP_ORIGIN: `https://127.0.0.1:${port}`,
    ONEASTER_SESSION_KEYS: `browser-test:${Buffer.alloc(32, 19).toString('base64url')}`,
    ONEASTER_AUTH_TIMEOUT_MS: '3000',
    ONEASTER_CLIENT_IP_HEADER: 'x-oneaster-client-ip',
    TURNSTILE_ENABLED: process.env.ONEASTER_E2E_TURNSTILE === '1' ? 'true' : 'false',
    TURNSTILE_SITE_KEY: 'isolated-browser-site-key',
    TURNSTILE_SECRET_KEY: 'isolated-browser-secret-key',
    NODE_EXTRA_CA_CERTS: tls.certificate,
  };
  if (mode === 'production' && process.env.ONEASTER_E2E_REUSE_BUILD !== '1')
    await buildContentTestClient(
      { ...process.env, ...contentEnvironment, NODE_EXTRA_CA_CERTS: tls.certificate },
      cancellation.signal,
    );
  cancellation.signal.throwIfAborted();
  return { tls, state, contentState, environment };
}

function startNext(environment: NodeJS.ProcessEnv) {
  const child = spawn(
    process.execPath,
    [
      ...(process.env.ONEASTER_E2E_TURNSTILE === '1'
        ? ['--preload', resolvePath('scripts/auth-e2e/install-turnstile-test-fetch.ts')]
        : []),
      'node_modules/next/dist/bin/next',
      mode === 'development' ? 'dev' : 'start',
      '--hostname',
      '127.0.0.1',
      '--port',
      String(nextPort),
    ],
    { env: environment, stdio: 'inherit' },
  );
  return {
    server: child,
    exited: new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', resolve);
    }),
  };
}

async function run() {
  const context = await startUpstreams();
  const next = startNext(context.environment);
  ({ server, exited } = next);
  const prematureExit = next.exited.then((status) => {
    throw new Error(`Authentication test server exited: ${status}`);
  });
  readiness = waitForHttp(`http://127.0.0.1:${nextPort}/health/live`, next.server);
  await Promise.race([readiness, cancelled, prematureExit]);
  cancellation.signal.throwIfAborted();
  proxy = await startAuthTestProxy({
    port,
    nextPort,
    tls: context.tls.options,
    state: context.state,
    contentState: context.contentState,
  });
  cancellation.signal.throwIfAborted();
  process.stdout.write(`Local authentication browser harness ready at ${proxy.origin}\n`);
  await Promise.race([cancelled, prematureExit]);
  cancellation.signal.throwIfAborted();
}

async function stopNext() {
  if (!server || !exited) return;
  if (server.exitCode !== null || server.signalCode !== null) {
    await assertPortAvailable(nextPort);
    return;
  }
  await stopProcess(server, exited, { port: nextPort, mode });
}

async function shutdown() {
  const failures: unknown[] = [];
  const cleanup = [
    () => proxy?.close(),
    stopNext,
    () => upstream && closeAuthTestServer(upstream.server),
    () => content && closeAuthTestServer(content.server),
  ];
  for (const close of cleanup) {
    try {
      await close();
    } catch (error) {
      failures.push(error);
    }
  }
  await readiness?.catch(() => {});
  if (failures.length > 0)
    throw new AggregateError(failures, 'Authentication test shutdown failed');
}

let failure: unknown;
try {
  await run();
} catch (error) {
  if (error !== cancellation.signal.reason) failure = error;
} finally {
  try {
    await shutdown();
  } catch (error) {
    failure = failure
      ? new AggregateError([failure, error], 'Authentication browser harness failed')
      : error;
  }
  process.removeListener('SIGTERM', terminate);
  process.removeListener('SIGINT', terminate);
}
if (failure) throw failure;

function showcaseProducerOrigin() {
  const value = process.env.ONEASTER_E2E_SHOWCASE_CMS_ORIGIN;
  if (!value) return null;
  const url = new URL(value);
  if (
    url.protocol !== 'http:' ||
    url.hostname !== '127.0.0.1' ||
    !url.port ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  )
    throw new Error('Showcase producer must be an isolated loopback HTTP origin');
  return url.origin;
}
