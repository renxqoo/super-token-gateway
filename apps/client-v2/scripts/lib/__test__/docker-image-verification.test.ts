import { expect, test } from 'vitest';
import { z } from 'zod';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

function dockerFixture(
  options: { allowOverlap?: boolean; exited?: boolean; probeFails?: boolean } = {},
) {
  const containers = new Map<
    string,
    { app: boolean; running: boolean; environment: Map<string, string> }
  >();
  const contentOrigin = 'http://127.0.0.1:9091';
  let probeCount = 0;
  function runDocker(args: string[]) {
    const name = args[args.indexOf('--name') + 1];
    if (args[0] === 'create') {
      const environment = new Map<string, string>();
      for (let index = 0; index < args.length; index++) {
        if (args[index] !== '--env') continue;
        const value = args[index + 1];
        const split = value.indexOf('=');
        environment.set(value.slice(0, split), value.slice(split + 1));
      }
      containers.set(name, { app: !args.includes('--eval'), running: false, environment });
    }
    const container = containers.get(args[1]);
    if (args[0] === 'start' && container) {
      if (
        container.app &&
        !options.allowOverlap &&
        [...containers.values()].some((item) => item.app && item.running)
      )
        throw new Error('EADDRINUSE: 127.0.0.1:9090');
      container.running = true;
    }
    if (args[0] === 'logs') {
      if (container?.app) return 'Invalid OneAster authentication configuration';
      return JSON.stringify({
        apiOrigin: 'https://127.0.0.1:44001',
        contentOrigin: container?.environment.get('ONEASTER_CONTENT_ORIGIN') ?? contentOrigin,
        token: 't'.repeat(64),
        sessionKeys: `release:${'A'.repeat(43)}`,
      });
    }
    if (args[0] === 'exec') {
      if (args[2] === 'node') return 'v26.13.0';
      probeCount++;
      if (options.probeFails) throw new Error('route unavailable');
    }
    if (args[0] === 'inspect')
      return JSON.stringify({ Running: !options.exited, Health: { Status: 'healthy' } });
    if (args[0] === 'rm') containers.delete(args.at(-1) ?? '');
    return '';
  }
  return {
    containers,
    runDocker: (args: string[]) => Promise.resolve(runDocker(args)),
    probes: () => probeCount,
  };
}

function verify(options: Parameters<typeof dockerFixture>[0] = {}) {
  const entry = resolve('scripts/lib/docker-image-verification.ts');
  const program = `
    import { verifyDockerImage } from ${JSON.stringify(entry)};
    ${dockerFixture.toString()}
    const fixture = dockerFixture(${JSON.stringify(options)});
    let error;
    try { await verifyDockerImage({ image: 'client:test', verificationImage: 'verification:test', runDocker: fixture.runDocker }); }
    catch (failure) { error = failure.message; }
    console.log(JSON.stringify({ error, containers: fixture.containers.size, probes: fixture.probes() }));
  `;
  return z
    .object({ error: z.string().optional(), containers: z.number(), probes: z.number() })
    .parse(
      JSON.parse(
        execFileSync(process.execPath, ['--eval', program], { encoding: 'utf8', timeout: 10000 }),
      ),
    );
}

test('final image verification releases the missing-configuration listener before starting the configured app', () => {
  const result = verify();
  expect(result.error).toBeUndefined();
  expect(result.probes).toBeGreaterThanOrEqual(2);
  expect(result.containers).toBe(0);
});

test('a stale HTTP response cannot pass verification when the candidate container has exited', () => {
  const result = verify({ allowOverlap: true, exited: true });
  expect(result.error).toContain('exited');
  expect(result.containers).toBe(0);
});

test('missing-configuration probe failure still removes every verification container', () => {
  const result = verify({ probeFails: true });
  expect(result.error).toContain('without secrets');
  expect(result.containers).toBe(0);
});
