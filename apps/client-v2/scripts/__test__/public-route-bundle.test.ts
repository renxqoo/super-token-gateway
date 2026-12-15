import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { collectRuntimeImports } from './collect-runtime-imports';

const directory = resolve('src/app/[locale]/(site)');
const cacheEntries = new Set(
  ['billing/cache.ts', 'analytics/cache.ts'].map((file) => resolve('src/modules/console', file)),
);

test('public routes cannot acquire console reads, UI or Recharts through shared navigation', () => {
  const entries = readdirSync(directory, { recursive: true })
    .map(String)
    .filter((file) => /(?:^|\/)(?:page|layout)\.tsx$/.test(file));
  expect(entries.filter((file) => /(?:^|\/)page\.tsx$/.test(file)).length).toBeGreaterThanOrEqual(
    4,
  );
  const routes = entries.map((entry) => resolve(directory, entry));
  routes.push(resolve('src/app/[locale]/layout.tsx'));
  for (const entry of routes) {
    const modules = [...collectRuntimeImports(entry)];
    expect(modules, entry).not.toContain('recharts');
    expect(
      modules.filter(
        (file) =>
          file.includes('/modules/console/') &&
          !cacheEntries.has(file) &&
          !/\/messages(?:\/index)?\.ts$/.test(file) &&
          file !== resolve('src/modules/console/routes.ts'),
      ),
      entry,
    ).toEqual([]);
  }
});

test.each(['billing', 'analytics'])(
  'the public %s cache entry excludes console reads, UI, actions and server credentials',
  (domain) => {
    const modules = [...collectRuntimeImports(resolve(`src/modules/console/${domain}/cache.ts`))];
    expect(modules).not.toContain('recharts');
    expect(modules).not.toContain('server-only');
    expect(modules.filter((file) => file.includes('/app/_actions/'))).toEqual([]);
    expect(
      modules.filter(
        (file) =>
          file.includes('/components/') ||
          (file.includes('/modules/console/') && !cacheEntries.has(file)),
      ),
    ).toEqual([]);
  },
);

test('the shared continuation provider does not load full creation workspaces through its public entry', () => {
  const modules = [...collectRuntimeImports(resolve('src/app/[locale]/layout.tsx'))];
  expect(
    modules.filter((file) =>
      /\/modules\/playground\/(?:image|video|audio|text)-playground\.tsx$/.test(file),
    ),
  ).toEqual([]);
});
