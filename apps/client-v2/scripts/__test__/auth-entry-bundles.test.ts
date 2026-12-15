import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { collectRuntimeImports } from './collect-runtime-imports';

const auth = resolve('src/modules/auth');
const screens = new Set([
  resolve(auth, 'auth-page.tsx'),
  resolve(auth, 'auth-form.tsx'),
  resolve(auth, 'screen/auth-screen.tsx'),
]);

test.each([
  'src/modules/playground/index.ts',
  'src/app/[locale]/console/console-auth-boundary.tsx',
  'src/modules/console/console-shell.tsx',
  'src/modules/console/billing/index.ts',
])('%s cannot acquire login and registration screens through session helpers', (entry) => {
  const dependencies = [...collectRuntimeImports(resolve(entry))];
  expect(dependencies.filter((dependency) => screens.has(dependency))).toEqual([]);
});

test.each([
  'src/modules/auth/index.ts',
  'src/modules/auth/provider.tsx',
  'src/modules/auth/session.ts',
  'src/modules/playground/index.ts',
])('%s cannot acquire the console account menu before it is needed', (entry) => {
  expect([...collectRuntimeImports(resolve(entry))]).not.toContain(
    resolve(auth, 'auth-account-menu.tsx'),
  );
});
