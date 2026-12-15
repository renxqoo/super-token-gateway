import { existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import configuration from '../../vitest.config';
import { matchCoveragePaths } from './match-coverage-paths';

const production = readdirSync(resolve('src'), { recursive: true })
  .map((path) => `src/${String(path)}`)
  .filter(
    (path) =>
      /\.tsx?$/.test(path) &&
      !/(?:^|\/)(?:__test__|testing)\//.test(path) &&
      !path.endsWith('/index.ts'),
  );

test('business implementations have one domain owner with no retired model modules', () => {
  expect(
    production.filter((path) =>
      /^src\/modules\/(?:catalog|model-detail|studio|media-studio)\//.test(path),
    ),
  ).toEqual([]);
  expect(production.some((path) => path.startsWith('src/modules/playground/service/'))).toBe(true);
  expect(
    production.some((path) => /\/models\/(?:domain|playground|service\/demo)\//.test(path)),
  ).toBe(false);
  expect(production.some((path) => /^src\/modules\/(?:demo|examples)\//.test(path))).toBe(false);
  expect(
    production.some((path) =>
      /^src\/modules\/console\/(?:keys|billing|analytics)\/demo\//.test(path),
    ),
  ).toBe(false);
  expect(
    production.filter((path) =>
      /^src\/app\/.*(?:create-model-playground|model-playground-store|model-reply)/.test(path),
    ),
  ).toEqual([]);
});

test('relocated business coverage gates retain thresholds and match production logic', () => {
  const coverage = configuration.test?.coverage;
  if (!coverage || !('thresholds' in coverage)) throw new Error('Coverage gates are unavailable');
  const { thresholds } = coverage;
  if (!thresholds) throw new Error('Coverage thresholds are unavailable');
  const expected = [
    'src/modules/models/pricing/*.{ts,tsx}',
    'src/{modules/console/{service/create-console-request.server,analytics/service/*,analytics/core-analytics-query,keys/create-keys-service.server,keys/core-key-validation,billing/server,account/query}.ts,lib/query/*.{ts,tsx}}',
    'src/modules/models/service/{cms,core}/*.server.ts',
    'src/modules/home/service/*.server.ts',
  ];
  const entries = Object.entries(thresholds).filter(
    ([pattern]) =>
      (pattern.startsWith('src/modules/') || pattern.startsWith('src/{modules/')) &&
      !pattern.startsWith('src/modules/auth/'),
  );
  expect(entries.map(([pattern]) => pattern)).toEqual(expected);
  expect(
    Object.keys(thresholds).some((pattern) =>
      /src\/(?:features|app\/models)|modules\/(?:catalog|model-detail)\//.test(pattern),
    ),
  ).toBe(false);
  for (const [pattern, threshold] of entries) {
    const expectedThreshold: {
      perFile?: boolean;
      statements?: number;
      lines: number;
      functions: number;
      branches: number;
    } = {
      lines: 90,
      functions: 90,
      branches: 85,
    };
    if (
      pattern.startsWith('src/modules/models/service/') ||
      pattern.startsWith('src/modules/models/pricing/')
    )
      expectedThreshold.perFile = true;
    if (pattern.startsWith('src/modules/models/pricing/')) expectedThreshold.statements = 90;
    expect(threshold).toEqual(expectedThreshold);
  }
  const excluded = new Set(matchCoveragePaths(coverage.exclude ?? [], production).flat());
  const source = production.filter((path) => !excluded.has(path));
  const matches = matchCoveragePaths(expected, source);
  for (const paths of matches) expect(paths.length).toBeGreaterThan(0);
  expect(matches[1].toSorted()).toEqual(
    [
      'src/modules/console/service/create-console-request.server.ts',
      'src/modules/console/analytics/service/analytics-values.server.ts',
      'src/modules/console/analytics/service/create-analytics-service.server.ts',
      'src/modules/console/analytics/service/export-requests.server.ts',
      'src/modules/console/analytics/service/read-usage-trend.server.ts',
      'src/modules/console/analytics/core-analytics-query.ts',
      'src/modules/console/keys/create-keys-service.server.ts',
      'src/modules/console/keys/core-key-validation.ts',
      'src/modules/console/billing/server.ts',
      'src/lib/query/account-query-scope.ts',
      'src/lib/query/query-client.ts',
      'src/lib/query/query-error.ts',
      'src/lib/query/query-focus-bridge.tsx',
      'src/lib/query/query-provider.tsx',
      'src/lib/query/query-read.ts',
      'src/lib/query/query-transport.ts',
      'src/modules/console/account/query.ts',
    ].toSorted(),
  );
  expect(existsSync(resolve('src/modules/console/use-console-resource.ts'))).toBe(false);
});

test('every coverage gate matches current production code and retains its business minimum', () => {
  const coverage = configuration.test?.coverage;
  if (!coverage || !('thresholds' in coverage)) throw new Error('Coverage gates are unavailable');
  const excluded = new Set(matchCoveragePaths(coverage.exclude ?? [], production).flat());
  const source = production.filter((path) => !excluded.has(path));
  for (const [pattern, threshold] of Object.entries(coverage.thresholds ?? {})) {
    if (!pattern.startsWith('src/')) continue;
    const [matches] = matchCoveragePaths([pattern], source);
    expect(matches.length, `Empty coverage gate: ${pattern}`).toBeGreaterThan(0);
    if (typeof threshold !== 'object') throw new Error(`Invalid coverage gate: ${pattern}`);
    expect(threshold.lines).toBeGreaterThanOrEqual(90);
    expect(threshold.functions).toBeGreaterThanOrEqual(90);
    expect(threshold.branches).toBeGreaterThanOrEqual(85);
  }
});
