import { defineConfig } from '@playwright/test';
import { resolve } from 'node:path';
import { realServiceLocales, realServiceTestIgnore } from './scripts/real-service-e2e/config';

const output = resolve(process.env.ONEASTER_REAL_OUTPUT_DIR ?? 'output/real-service/latest');

export default defineConfig({
  testDir: './e2e/real',
  testMatch: '**/*.real.ts',
  outputDir: resolve(output, 'screenshots'),
  reporter: [['./scripts/real-service-e2e/reporter.ts', { output }]],
  fullyParallel: false,
  workers: 1,
  forbidOnly: true,
  retries: 0,
  timeout: 30000,
  expect: { timeout: 10000 },
  projects: realServiceLocales().flatMap((locale) =>
    [
      { name: 'desktop', viewport: { width: 1440, height: 1000 } },
      { name: 'mobile', viewport: { width: 390, height: 844 } },
    ].map(({ name, viewport }) => ({
      name: `${locale}-${name}`,
      testIgnore: realServiceTestIgnore(locale, name),
      metadata: { locale },
      use: { viewport },
    })),
  ),
  use: {
    baseURL: process.env.ONEASTER_REAL_APP_ORIGIN,
    browserName: 'chromium',
    headless: true,
    ignoreHTTPSErrors: false,
    permissions: ['clipboard-read', 'clipboard-write'],
    trace: 'off',
    video: 'off',
    screenshot: 'off',
    timezoneId: 'UTC',
  },
});
