import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import configuration from '../../vitest.config';
import { matchCoveragePaths } from './match-coverage-paths';

test('auth coverage gates include session store and service files without overlap or test fixtures', () => {
  const coverage = configuration.test?.coverage;
  if (!coverage || !('thresholds' in coverage)) throw new Error('Coverage gates are unavailable');
  const { thresholds } = coverage;
  if (!thresholds) throw new Error('Coverage thresholds are unavailable');
  expect(
    Object.entries(thresholds).find(([pattern]) => pattern === 'src/lib/validation.ts')?.[1],
  ).toEqual({
    lines: 90,
    statements: 90,
    functions: 90,
    branches: 85,
  });
  const entries = Object.entries(thresholds).filter(([pattern]) =>
    pattern.startsWith('src/modules/auth/'),
  );
  const patterns = entries.map(([pattern]) => pattern);
  expect(patterns).toEqual([
    'src/modules/auth/{!(server|*.server),store/*,screen/*}.{ts,tsx}',
    'src/modules/auth/{server,*.server,service/*}.{ts,tsx}',
  ]);
  expect(Object.keys(thresholds).some((pattern) => pattern.includes('src/features/auth'))).toBe(
    false,
  );
  for (const [, threshold] of entries)
    expect(threshold).toEqual({ lines: 90, statements: 90, functions: 90, branches: 85 });
  const production = readdirSync(resolve('src/modules/auth'), { recursive: true })
    .map(String)
    .filter((name) => /\.tsx?$/.test(name) && !/(?:^|\/)(?:__test__|testing)\//.test(name))
    .map((name) => `src/modules/auth/${name}`);
  const excluded = new Set(matchCoveragePaths(coverage.exclude ?? [], production).flat());
  const files = production.filter((file) => !excluded.has(file));
  const fixture = 'src/modules/auth/testing/auth-fixtures.server.ts';
  const serviceFixture = 'src/modules/auth/service/__test__/fixture.server.ts';
  const storeFixture = 'src/modules/auth/store/__test__/auth-controller-fixture.ts';
  const paths = [...files, fixture, serviceFixture, storeFixture];
  const [client, server] = matchCoveragePaths(patterns, paths);
  expect(client.length).toBeGreaterThan(0);
  expect(server.length).toBeGreaterThan(0);
  expect(client.filter((file) => server.includes(file))).toEqual([]);
  expect([...client, ...server].toSorted()).toEqual(files.toSorted());
  expect(client).toContain('src/modules/auth/auth-account-menu.tsx');
  const store = files.filter((file) => file.startsWith('src/modules/auth/store/'));
  expect(store.length).toBeGreaterThan(0);
  expect(client.filter((file) => file.startsWith('src/modules/auth/store/'))).toEqual(store);
  expect(client).not.toContain('src/modules/auth/server.ts');
  expect(server).toContain('src/modules/auth/server.ts');
  expect(server).toContain('src/modules/auth/service/create-auth-service.server.ts');
  expect(server).toContain('src/modules/auth/service/auth-server-types.ts');
  expect(server).toContain('src/modules/auth/service/create-auth-request.server.ts');
  expect(server).toContain('src/modules/auth/service/create-auth-api.server.ts');
  expect([...client, ...server]).not.toContain(fixture);
  expect([...client, ...server]).not.toContain(serviceFixture);
  expect([...client, ...server]).not.toContain(storeFixture);
});
