import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      'server-only': resolve('node_modules/next/dist/compiled/server-only/empty.js'),
    },
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'node',
          environment: 'node',
          include: [
            'deploy/**/__test__/**/*.test.ts',
            'src/modules/playground/__test__/gateway*.test.ts',
            'src/modules/models/catalog/__test__/catalog-ssr-gc.test.tsx',
          ],
        },
      },
      {
        extends: true,
        test: {
          name: 'dom',
          environment: 'happy-dom',
          setupFiles: ['./vitest.setup.ts'],
          include: ['src/**/__test__/*.test.{ts,tsx}', 'scripts/**/__test__/*.test.ts'],
          exclude: [
            'src/modules/playground/__test__/gateway*.test.ts',
            'src/modules/models/catalog/__test__/catalog-ssr-gc.test.tsx',
          ],
        },
      },
    ],
    restoreMocks: true,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        'src/**/__test__/**',
        'src/**/index.ts',
        'src/**/testing/**',
        'src/app/**/{page,layout,not-found,loading,error,global-error,template,default}.tsx',
        'src/components/ui/icon-paths.tsx',
      ],
      reporter: ['text', 'json-summary', 'html'],
      thresholds: {
        'src/modules/models/pricing/*.{ts,tsx}': {
          perFile: true,
          statements: 90,
          branches: 85,
          functions: 90,
          lines: 90,
        },
        'src/lib/validation.ts': {
          lines: 90,
          statements: 90,
          functions: 90,
          branches: 85,
        },
        'src/modules/auth/{!(server|*.server),store/*,screen/*}.{ts,tsx}': {
          lines: 90,
          statements: 90,
          functions: 90,
          branches: 85,
        },
        'src/modules/auth/{server,*.server,service/*}.{ts,tsx}': {
          lines: 90,
          statements: 90,
          functions: 90,
          branches: 85,
        },
        'src/{modules/console/{service/create-console-request.server,analytics/service/*,analytics/core-analytics-query,keys/create-keys-service.server,keys/core-key-validation,billing/server,account/query}.ts,lib/query/*.{ts,tsx}}':
          { lines: 90, functions: 90, branches: 85 },
        'src/lib/credits.ts': { statements: 90, lines: 90, functions: 90, branches: 85 },
        'src/modules/models/service/{cms,core}/*.server.ts': {
          perFile: true,
          lines: 90,
          functions: 90,
          branches: 85,
        },
        'src/modules/home/service/*.server.ts': { lines: 90, functions: 90, branches: 85 },
      },
    },
  },
});
