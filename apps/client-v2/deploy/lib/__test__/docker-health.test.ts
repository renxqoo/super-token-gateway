import { afterEach, describe, expect, it, vi } from 'vitest';
import { probeDockerHealth } from '../docker-health';
import type { DockerRun } from '../docker-types';

const config = { origin: 'https://oneaster.ai', hostname: 'oneaster.ai', port: 9090 };

afterEach(() => vi.unstubAllGlobals());

function localHealth(): void {
  vi.stubGlobal('fetch', (url: string) => {
    const key = url.endsWith('live') ? 'live' : 'ready';
    return Promise.resolve(new Response(JSON.stringify({ [key]: true }), { status: 200 }));
  });
}

function edgeHealth(command: string[]): Promise<string> {
  const key = command.at(-1)?.endsWith('live') ? 'live' : 'ready';
  return Promise.resolve(`${JSON.stringify({ [key]: true })}\n200`);
}

function unavailableReadiness(command: string[]): Promise<string> {
  return command.at(-1)?.endsWith('ready')
    ? Promise.resolve('{"ready":false}\n200')
    : edgeHealth(command);
}

describe('Docker production health contract', () => {
  it.each(['{}\n302', '<html>wrong site</html>\n200', '{"ready":false}\n200'])(
    'rejects misleading HTTPS health response %s',
    async (output) => {
      localHealth();
      await expect(probeDockerHealth(config, () => Promise.resolve(output))).rejects.toThrow();
    },
  );
  it('requires both local and TLS live and ready checks before accepting deployment', async () => {
    localHealth();
    const run = vi.fn<DockerRun>(edgeHealth);
    await probeDockerHealth(config, run);
    expect(run.mock.calls.map(([command]) => command.at(-1))).toEqual([
      'https://oneaster.ai/health/live',
      'https://oneaster.ai/health/ready',
    ]);
  });

  it.each([201, 302, 503])(
    'rejects a local HTTP %i response even when its live body is true',
    async (status) => {
      vi.stubGlobal('fetch', () => Promise.resolve(new Response('{"live":true}', { status })));
      await expect(probeDockerHealth(config, edgeHealth)).rejects.toThrow('HTTP 200');
    },
  );

  it.each([201, 302, 503])(
    'rejects a TLS HTTP %i response even when its live body is true',
    async (status) => {
      localHealth();
      await expect(
        probeDockerHealth(config, () => Promise.resolve(`{"live":true}\n${status}`)),
      ).rejects.toThrow('HTTP 200');
    },
  );

  it('accepts a 503 readiness reporting ready=false while the CMS is not deployed', async () => {
    vi.stubGlobal('fetch', (url: string) => {
      if (url.endsWith('live')) return Promise.resolve(new Response('{"live":true}'));
      return Promise.resolve(new Response('{"ready":false}', { status: 503 }));
    });
    const run = vi.fn<DockerRun>((command: string[]) =>
      command.at(-1)?.endsWith('ready')
        ? Promise.resolve('{"ready":false}\n503')
        : edgeHealth(command),
    );
    await probeDockerHealth(config, run);
    expect(run.mock.calls[1]?.[0]).not.toContain('--fail');
  });

  it('still rejects a degraded readiness whose body does not report ready=false', async () => {
    vi.stubGlobal('fetch', (url: string) => {
      if (url.endsWith('live')) return Promise.resolve(new Response('{"live":true}'));
      return Promise.resolve(new Response('{"error":"bad gateway"}', { status: 503 }));
    });
    await expect(probeDockerHealth(config, unavailableReadiness)).rejects.toThrow('ready=false');
  });

  it('does not accept a readiness failure from the TLS origin when local readiness is healthy', async () => {
    localHealth();
    await expect(probeDockerHealth(config, unavailableReadiness)).rejects.toThrow('ready=true');
  });

  it('does not disclose malformed health response content in errors', async () => {
    vi.stubGlobal('fetch', () =>
      Promise.resolve(new Response('private upstream body', { status: 200 })),
    );
    await expect(probeDockerHealth(config, edgeHealth)).rejects.toThrow('valid JSON');
    await expect(probeDockerHealth(config, edgeHealth)).rejects.not.toThrow(
      'private upstream body',
    );
  });
});
