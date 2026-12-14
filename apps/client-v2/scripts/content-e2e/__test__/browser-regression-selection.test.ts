import { expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';

function testTitles(value: unknown): string[] {
  if (!value || typeof value !== 'object') return [];
  const title = Reflect.get(value, 'title');
  const tests = Reflect.get(value, 'tests');
  const own = typeof title === 'string' && Array.isArray(tests) ? [title] : [];
  const suites: unknown = Reflect.get(value, 'suites');
  const specs: unknown = Reflect.get(value, 'specs');
  return [
    ...own,
    ...(Array.isArray(suites) ? suites.flatMap(testTitles) : []),
    ...(Array.isArray(specs) ? specs.flatMap(testTitles) : []),
  ];
}

function listTests(excludeSmoke: boolean, ...selection: string[]) {
  return testTitles(
    JSON.parse(
      execFileSync(
        process.execPath,
        ['node_modules/playwright/cli.js', 'test', '--list', '--reporter=json', ...selection],
        {
          env: { ...process.env, ONEASTER_E2E_EXCLUDE_SMOKE: excludeSmoke ? '1' : '0' },
          encoding: 'utf8',
          timeout: 15000,
          maxBuffer: 8 * 1024 * 1024,
        },
      ),
    ),
  );
}

test('remaining CI regression excludes completed smoke in dependency projects and retains every other case', () => {
  const all = listTests(false);
  expect(all.some((title) => title.startsWith('pilot:'))).toBe(true);
  const remaining = listTests(true);
  expect(remaining.length).toBeGreaterThan(0);
  expect(remaining.toSorted()).toEqual(
    all.filter((title) => !title.startsWith('pilot:')).toSorted(),
  );
}, 30000);

test('default browser regression excludes timing samples that are still available on demand', () => {
  const sampling = listTests(false, '--config=playwright.performance.config.ts');
  expect(sampling).toHaveLength(60);
  expect(listTests(false).filter((title) => sampling.includes(title))).toEqual([]);
}, 30000);
