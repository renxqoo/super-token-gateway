import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { collectRuntimeImports } from './collect-runtime-imports';

const directory = resolve('src/modules/auth');
const files = readdirSync(directory, { recursive: true })
  .map(String)
  .filter((name) => /\.tsx?$/.test(name) && !/(?:^|\/)(?:__test__|testing)\//.test(name));
const clientEntries = [
  ...new Set([
    'index.ts',
    ...files.filter(
      (name) =>
        name.startsWith('store/') ||
        readFileSync(resolve(directory, name), 'utf8').startsWith("'use client';"),
    ),
  ]),
].toSorted();

test.each(clientEntries)(
  'auth client entry %s cannot reach server runtime or Node dependencies',
  (entry) => {
    const dependencies = [...collectRuntimeImports(resolve(directory, entry))];
    expect(
      dependencies.filter(
        (dependency) =>
          dependency === 'server-only' ||
          dependency === 'next/headers' ||
          dependency.startsWith('node:') ||
          dependency.endsWith('.server.ts') ||
          dependency === resolve(directory, 'server.ts'),
      ),
    ).toEqual([]);
  },
);

test('auth has no parallel server or API implementation directories', () => {
  expect(files.filter((name) => /^(?:server|api)\//.test(name))).toEqual([]);
});

test('auth server implementations and private tests belong to service', () => {
  const entries = files.filter((name) => name.endsWith('.server.ts'));
  expect(entries.length).toBeGreaterThan(0);
  expect(entries.every((name) => name.startsWith('service/'))).toBe(true);
  expect(
    readdirSync(resolve(directory, '__test__')).filter((name) => name.endsWith('.server.test.ts')),
  ).toEqual([]);
  expect([...collectRuntimeImports(resolve(directory, 'service/auth-server-types.ts'))]).toEqual([
    resolve(directory, 'service/auth-server-types.ts'),
  ]);
});

const protocolEntries = [
  'service/account-security-api.server.ts',
  'service/create-auth-api.server.ts',
  'service/create-auth-request.server.ts',
  'service/parse-auth-bundle.server.ts',
  'service/encrypt-login-password.server.ts',
];

test.each(protocolEntries)(
  'remote auth API %s cannot reach application or framework runtime',
  (entry) => {
    const allowed = new Set([
      resolve(directory, 'auth-contract.ts'),
      resolve(directory, 'auth-credential-validation.ts'),
      resolve(directory, 'service/auth-value-guards.server.ts'),
      resolve('src/lib/validation.ts'),
      resolve('src/lib/gateway-url.ts'),
      resolve('src/lib/async.ts'),
      resolve('src/lib/schedule-deadline.ts'),
      ...protocolEntries.map((name) => resolve(directory, name)),
    ]);
    const dependencies = [...collectRuntimeImports(resolve(directory, entry))];
    expect(
      dependencies.filter(
        (dependency) =>
          /^(?:next|react)(?:\/|$)/.test(dependency) ||
          (dependency.startsWith(`${resolve('src')}/`) && !allowed.has(dependency)),
      ),
    ).toEqual([]);
  },
);

test('shared validation has no framework, application or server runtime dependencies', () => {
  const entry = resolve('src/lib/validation.ts');
  expect([...collectRuntimeImports(entry)]).toEqual([entry]);
});

test.each(['async', 'schedule-deadline'])(
  'shared time foundation %s cannot reach framework or application runtime',
  (name) => {
    const allowed = new Set(
      ['async', 'schedule-deadline'].map((entry) => resolve(`src/lib/${entry}.ts`)),
    );
    expect(
      [...collectRuntimeImports(resolve(`src/lib/${name}.ts`))].filter(
        (dependency) => !allowed.has(dependency),
      ),
    ).toEqual([]);
  },
);
