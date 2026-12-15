import { sleep } from 'bun';
import { z } from 'zod';
import type { DockerCommand } from './docker-release';

interface VerificationOptions {
  image: string;
  verificationImage: string;
  runDocker: DockerCommand;
}

interface Fixture {
  apiOrigin: string;
  contentOrigin: string;
  token: string;
  sessionKeys: string;
}

const fixtureProgram = `
import { createAuthTestState } from './scripts/auth-e2e/create-auth-test-state';
import { readAuthTestTls } from './scripts/auth-e2e/read-auth-test-tls';
import { startAuthTestUpstream } from './scripts/auth-e2e/start-auth-test-upstream';
import { createContentTestState, startContentTestUpstream } from './scripts/content-e2e/start-content-test-upstream';
import { closeAuthTestServer } from './scripts/auth-e2e/listen-auth-test-server';
import { Buffer } from 'node:buffer';
const builtContentOrigin = new URL(process.env.ONEASTER_CONTENT_ORIGIN ?? 'http://127.0.0.1:9091');
const state = createAuthTestState();
const tls = readAuthTestTls();
const upstream = await startAuthTestUpstream(state, tls.options);
const contentTls = builtContentOrigin.protocol === 'https:' ? tls.options : undefined;
const contentPort = Number(builtContentOrigin.port) || (builtContentOrigin.protocol === 'https:' ? 443 : 80);
const content = await startContentTestUpstream(createContentTestState(), contentTls, contentPort);
console.log(JSON.stringify({
  apiOrigin: upstream.origin,
  contentOrigin: builtContentOrigin.origin,
  token: state.loginProxyToken,
  sessionKeys: 'release:' + Buffer.alloc(32, 7).toString('base64url'),
}));
process.on('SIGTERM', () => {
  void (async () => {
    await closeAuthTestServer(upstream.server);
    await closeAuthTestServer(content.server);
    process.exit(0);
  })();
});
await new Promise(() => {});
`;

async function remove(runDocker: DockerCommand, name: string) {
  try {
    await runDocker(['rm', '--force', name], { cleanup: true });
  } catch (error) {
    if (error instanceof Error && error.message.includes('No such container')) return;
    throw error;
  }
}

async function fixtureReady(runDocker: DockerCommand, name: string): Promise<Fixture> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const logs = await runDocker(['logs', name]);
    if (logs.trim()) {
      const value = z
        .object({
          apiOrigin: z.url(),
          contentOrigin: z.string(),
          token: z.string().regex(/^[A-Za-z0-9_-]{32,128}$/),
          sessionKeys: z.string().regex(/^[\w-]{1,32}:[A-Za-z0-9_-]{43}$/),
        })
        .parse(JSON.parse(logs.trim()));
      const api = new URL(value.apiOrigin);
      if (api.protocol !== 'https:' || api.hostname !== '127.0.0.1' || !api.port)
        throw new Error('Docker runtime verification requires an isolated loopback auth upstream');
      if (
        value.contentOrigin !==
        new URL(process.env.ONEASTER_CONTENT_ORIGIN ?? 'http://127.0.0.1:9091').origin
      )
        throw new Error('Content fixture must listen on the origin fixed into the release build');
      return value;
    }
    await sleep(100);
  }
  throw new Error('Isolated Docker upstream fixture did not start');
}

async function rejectsMissingConfig(options: VerificationOptions, network: string, name: string) {
  await options.runDocker([
    'create',
    '--name',
    name,
    '--init',
    '--network',
    `container:${network}`,
    '--env',
    'NODE_ENV=production',
    '--env',
    'HOSTNAME=127.0.0.1',
    '--env',
    'PORT=9090',
    '--env',
    `ONEASTER_SITE_ORIGIN=${process.env.ONEASTER_SITE_ORIGIN ?? 'https://oneaster.ai'}`,
    '--env',
    `ONEASTER_CONTENT_ORIGIN=${process.env.ONEASTER_CONTENT_ORIGIN ?? 'http://127.0.0.1:9091'}`,
    options.image,
  ]);
  await options.runDocker(['start', name]);
  const program = `const deadline = Date.now() + 30000;
while (Date.now() < deadline) {
  const response = await fetch('http://127.0.0.1:9090/login', { redirect: 'manual', signal: AbortSignal.timeout(2000) }).catch(() => null);
  if (response?.status === 200) process.exit(0);
  if (response && response.status !== 200) {
    console.error('login page rejected without secrets: ' + response.status);
    process.exit(1);
  }
  await Bun.sleep(200);
}
console.error('login page never became reachable');
process.exit(1);`;
  try {
    await options.runDocker(['exec', network, 'bun', '--eval', program]);
  } catch (error) {
    const logs = await options.runDocker(['logs', name], { includeStderr: true });
    throw new Error(`Runtime without secrets misbehaved: ${logs}`, {
      cause: error,
    });
  }
  const logs = await options.runDocker(['logs', name], { includeStderr: true });
  if (!logs.includes('Invalid OneAster authentication configuration'))
    throw new Error(`Runtime did not report its invalid configuration: ${logs}`);
}

async function assertRunning(options: VerificationOptions, container: string) {
  const output = await options.runDocker(['inspect', '--format', '{{json .State}}', container]);
  const state = z
    .object({
      Running: z.boolean(),
      Health: z.object({ Status: z.enum(['starting', 'healthy', 'unhealthy']) }),
    })
    .parse(JSON.parse(output));
  if (!state.Running) {
    const logs = await options.runDocker(['logs', container], { includeStderr: true });
    throw new Error(`Final Docker runtime exited before completing health checks: ${logs}`);
  }
  return state.Health.Status === 'healthy';
}

async function runtimeReady(
  options: VerificationOptions,
  containers: { backend: string; runtime: string },
) {
  const program = `import { verifyReleaseResponses } from './scripts/lib/docker-image-health'; await verifyReleaseResponses('http://127.0.0.1:9090');`;
  const deadline = Date.now() + 60_000;
  let lastError: unknown;
  while (Date.now() < deadline) {
    await assertRunning(options, containers.runtime);
    try {
      await options.runDocker(['exec', containers.backend, 'bun', '--eval', program]);
    } catch (error) {
      lastError = error;
      await sleep(200);
      continue;
    }
    if (await assertRunning(options, containers.runtime)) return;
    await sleep(200);
  }
  throw new Error(
    'Final Docker runtime did not pass health, anonymous routing and static asset checks',
    { cause: lastError },
  );
}

async function verifyRuntime(
  options: VerificationOptions,
  fixture: Fixture,
  containers: { backend: string; runtime: string },
) {
  const env = {
    NODE_ENV: 'production',
    HOSTNAME: '127.0.0.1',
    PORT: '9090',
    NEXT_TELEMETRY_DISABLED: '1',
    ONEASTER_APP_ORIGIN: 'https://localhost:9090',
    ONEASTER_SITE_ORIGIN: process.env.ONEASTER_SITE_ORIGIN ?? 'https://oneaster.ai',
    ONEASTER_API_ORIGIN: fixture.apiOrigin,
    ONEASTER_LOGIN_PROXY_TOKEN: fixture.token,
    ONEASTER_SESSION_KEYS: fixture.sessionKeys,
    ONEASTER_CLIENT_IP_HEADER: 'x-oneaster-client-ip',
    ONEASTER_CONTENT_ORIGIN: fixture.contentOrigin,
    NODE_EXTRA_CA_CERTS: '/app/e2e/support/tls/local-test-cert.pem',
  };
  await options.runDocker([
    'create',
    '--name',
    containers.runtime,
    '--init',
    '--network',
    `container:${containers.backend}`,
    ...Object.entries(env).flatMap(([key, value]) => ['--env', `${key}=${value}`]),
    options.image,
  ]);
  await options.runDocker(['start', containers.runtime]);
  await runtimeReady(options, containers);
}

async function cleanupContainers(runDocker: DockerCommand, names: string[]) {
  const backend = names.at(-1);
  const results = await Promise.allSettled(
    names.slice(0, -1).map((name) => remove(runDocker, name)),
  );
  if (backend) await remove(runDocker, backend);
  const rejected = results.find((result) => result.status === 'rejected');
  if (rejected?.status === 'rejected') throw rejected.reason;
}

export async function verifyDockerImage(options: VerificationOptions) {
  const uuid = crypto.randomUUID();
  const backend = `oneaster-image-fixture-${uuid}`;
  const invalid = `oneaster-image-invalid-${uuid}`;
  const runtime = `oneaster-image-runtime-${uuid}`;
  try {
    await options.runDocker([
      'create',
      '--name',
      backend,
      '--init',
      '--network',
      'none',
      '--env',
      `ONEASTER_CONTENT_ORIGIN=${process.env.ONEASTER_CONTENT_ORIGIN ?? 'http://127.0.0.1:9091'}`,
      '--volume',
      `${process.cwd()}/e2e/support/tls/local-test-cert.pem:/app/e2e/support/tls/local-test-cert.pem:ro`,
      '--volume',
      `${process.cwd()}/e2e/support/tls/local-test-key.pem:/app/e2e/support/tls/local-test-key.pem:ro`,
      options.verificationImage,
      'bun',
      '--eval',
      fixtureProgram,
    ]);
    await options.runDocker(['start', backend]);
    const fixture = await fixtureReady(options.runDocker, backend);
    await rejectsMissingConfig(options, backend, invalid);
    await remove(options.runDocker, invalid);
    await verifyRuntime(options, fixture, { backend, runtime });
  } finally {
    await cleanupContainers(options.runDocker, [runtime, invalid, backend]);
  }
}
