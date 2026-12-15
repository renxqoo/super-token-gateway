import { defineConfig } from '@playwright/test';
import { X509Certificate, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const development = process.env.ONEASTER_E2E_MODE === 'development';
const external = process.env.ONEASTER_E2E_EXTERNAL === '1';
const protocol = external ? 'http' : 'https';
const port = Number(process.env.ONEASTER_E2E_PORT ?? (development ? 4287 : 4291));

function fixtureCertificateArgument() {
  const certificate = new X509Certificate(
    readFileSync(new URL('./e2e/support/tls/local-test-cert.pem', import.meta.url)),
  );
  const fingerprint = createHash('sha256')
    .update(certificate.publicKey.export({ type: 'spki', format: 'der' }))
    .digest('base64');
  return `--ignore-certificate-errors-spki-list=${fingerprint}`;
}

export default defineConfig({
  testDir: './e2e',
  grepInvert: process.env.ONEASTER_E2E_EXCLUDE_SMOKE === '1' ? /pilot:/ : undefined,
  projects: [
    {
      name: 'journeys',
      testMatch: '**/*.spec.ts',
      testIgnore: [
        '**/native-content.spec.ts',
        '**/content-feedback.spec.ts',
        '**/agreements.spec.ts',
        '**/announcements.spec.ts',
        '**/social-links.spec.ts',
        '**/navigation-menus.spec.ts',
        '**/auth-turnstile.spec.ts',
        '**/query-performance.spec.ts',
      ],
    },
    {
      name: 'publication-faults',
      testMatch: [
        '**/native-content.spec.ts',
        '**/content-feedback.spec.ts',
        '**/agreements.spec.ts',
        '**/announcements.spec.ts',
        '**/social-links.spec.ts',
        '**/navigation-menus.spec.ts',
      ],
      fullyParallel: false,
      workers: 1,
      dependencies: ['journeys'],
    },
  ],
  fullyParallel: true,
  forbidOnly: true,
  retries: 0,
  timeout: 30000,
  expect: { timeout: 10000 },
  use: {
    baseURL: `${protocol}://127.0.0.1:${port}`,
    ignoreHTTPSErrors: false,
    headless: true,
    launchOptions: { args: external ? [] : [fixtureCertificateArgument()] },
    trace: 'retain-on-failure',
    viewport: { width: 1440, height: 1000 },
  },
  webServer: external
    ? undefined
    : {
        command: 'bun scripts/start-auth-e2e-server.ts',
        env: { ONEASTER_E2E_PORT: String(port) },
        url: `https://127.0.0.1:${port}/health/live`,
        ignoreHTTPSErrors: false,
        reuseExistingServer: false,
        timeout: 120000,
        gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
      },
});
