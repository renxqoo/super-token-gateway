import { cp, mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { dockerReleaseDeployFiles } from '../../../scripts/lib/release-deployment';
import { describe, expect, it } from 'vitest';
import { parseProductionConfig } from '../config';

const validEnv = `NODE_ENV=production\nHOSTNAME=127.0.0.1\nPORT=9090\nNEXT_TELEMETRY_DISABLED=1\nONEASTER_APP_ORIGIN=https://oneaster.test\nONEASTER_SITE_ORIGIN=https://oneaster.test\nONEASTER_API_ORIGIN=http://127.0.0.1:8081\nONEASTER_SESSION_KEYS=prod:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\nONEASTER_CLIENT_IP_HEADER=x-oneaster-client-ip\nONEASTER_CONTENT_ORIGIN=http://127.0.0.1:9091\n`;

describe('production configuration', () => {
  it('accepts private API origins and the HTTPS public origin', () => {
    expect(parseProductionConfig(validEnv)).toEqual({
      origin: 'https://oneaster.test',
      hostname: 'oneaster.test',
      port: 9090,
    });
  });

  it('accepts an explicit public API origin alongside an internal Core origin', () => {
    expect(() =>
      parseProductionConfig(`${validEnv}ONEASTER_PUBLIC_API_ORIGIN=https://api.oneaster.test\n`),
    ).not.toThrow();
  });

  it.each(['bun', 'node'])(
    'runtime switching no longer rejects the supported %s launcher',
    (runtime) => {
      expect(parseProductionConfig(`${validEnv}ONEASTER_RUNTIME=${runtime}\n`)).toEqual({
        origin: 'https://oneaster.test',
        hostname: 'oneaster.test',
        port: 9090,
      });
    },
  );

  it.each([
    'ONEASTER_RUNTIME=python',
    'ONEASTER_RUNTIME=',
    'ONEASTER_CORE_SERVICE_TOKEN=short',
    'ONEASTER_LOGIN_PROXY_TOKEN=obsolete',
  ])('rejects unsupported runtime or obsolete gateway credentials: %s', (line) =>
    expect(() => parseProductionConfig(`${validEnv}${line}\n`)).toThrow(),
  );
  it('accepts prefixed native gateway deployment without Core secrets', () => {
    expect(() =>
      parseProductionConfig(
        `${validEnv.replace('http://127.0.0.1:8081', 'https://api.oneaster.test/gateway-test')}ONEASTER_PUBLIC_API_ORIGIN=https://api.oneaster.test/gateway-test\n`,
      ),
    ).not.toThrow();
  });

  it.each([
    'http://api.oneaster.test',
    'https://api.oneaster.test/../escape',
    'https://api.oneaster.test/v1',
    'https://user:secret@api.oneaster.test',
    'https://api.oneaster.test?token=secret',
    'https://api.oneaster.test#fragment',
  ])('rejects an unsafe public API origin %s', (value) => {
    expect(() =>
      parseProductionConfig(`${validEnv}ONEASTER_PUBLIC_API_ORIGIN=${value}\n`),
    ).toThrow();
  });

  it.each([
    ['HOSTNAME=127.0.0.1', 'HOSTNAME=0.0.0.0'],
    ['https://oneaster.test', 'http://oneaster.test'],
    ['https://oneaster.test', 'https://oneaster.test/path'],
    ['https://oneaster.test', 'https://admin.example.com'],
    ['PORT=9090', 'PORT=443'],
    ['PORT=9090', 'PORT=99999'],
    ['http://127.0.0.1:8081', 'http://user:password@127.0.0.1:8081'],
    ['http://127.0.0.1:9091', 'https://cms.example.com'],
    [
      'ONEASTER_SESSION_KEYS=prod:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      'ONEASTER_SESSION_KEYS=REPLACE_WITH_SESSION_KEYS',
    ],
  ])('rejects unsafe or incomplete setting %s', (before, after) => {
    expect(() => parseProductionConfig(validEnv.replace(before, after))).toThrow();
  });

  it('rejects duplicate keys, public secrets and shell interpolation without echoing secrets', () => {
    for (const line of [
      'PORT=9092',
      'NEXT_PUBLIC_LOGIN_PROXY_TOKEN=private',
      'UNSUPPORTED=$(command)',
    ])
      expect(() => parseProductionConfig(`${validEnv}${line}\n`)).toThrow(
        'unique supported KEY=value',
      );
  });
});

it('packaged deploy CLI resolves without any source assets', async () => {
  const root = await mkdtemp(join(tmpdir(), 'oneaster-deploy-config-'));
  try {
    for (const file of dockerReleaseDeployFiles) {
      await mkdir(dirname(join(root, file)), { recursive: true });
      await cp(resolve(file), join(root, file));
    }
    const result = spawnSync(
      process.execPath,
      [
        '--eval',
        `await import('./deploy/docker.ts'); const {parseProductionConfig} = await import('./deploy/lib/config.ts'); console.log(parseProductionConfig(${JSON.stringify(validEnv)}).hostname)`,
      ],
      {
        cwd: root,
        encoding: 'utf8',
      },
    );
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe('oneaster.test');
    expect(result.stderr).not.toContain('Cannot find module');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.each([
  'https://api.oneaster.test/%2fescape',
  'https://api.oneaster.test/a//b',
  'https://api.oneaster.test/a/./b',
  `https://api.oneaster.test/${'a'.repeat(2048)}`,
  'http://api.oneaster.test/gateway-test',
])('rejects unsafe or unbounded internal gateway base %s', (value) => {
  expect(() => parseProductionConfig(validEnv.replace('http://127.0.0.1:8081', value))).toThrow();
});
