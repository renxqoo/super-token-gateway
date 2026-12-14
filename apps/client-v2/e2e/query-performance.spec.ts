import { expect, test } from './support/browser-fixture';
import { signInForTest } from './support/login-auth-test-user';
import { controlStripe } from './support/stripe-control';
import { controlAuthTest } from './support/auth-control';
import {
  captureStage,
  installPerformanceObserver,
  observeRequests,
  observeVisibleQuote,
  savePerformanceSample,
} from './support/query-performance';
import type { Page } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { platform, arch, release } from 'node:os';
import { createHash } from 'node:crypto';

test.describe.configure({ mode: 'serial', timeout: 60000 });

test.beforeAll(async ({ browser }) => {
  const directory = resolve(
    'output/query-performance',
    process.env.ONEASTER_PERF_LABEL ?? 'baseline',
  );
  await mkdir(directory, { recursive: true });
  await writeFile(
    resolve(directory, 'environment.json'),
    `${JSON.stringify(
      {
        browserVersion: browser.version(),
        browserType: browser.browserType().name(),
        os: { platform: platform(), arch: arch(), release: release() },
        runtimeVersion: process.version,
        viewport: { width: 1440, height: 1000 },
        mode: process.env.ONEASTER_E2E_MODE ?? 'production',
        fixture: { heroBackground: true },
        package: JSON.parse(await readFile('package.json', 'utf8')) as unknown,
        probeSha256: Object.fromEntries(
          await Promise.all(
            [
              'e2e/query-performance.spec.ts',
              'e2e/support/query-performance.ts',
              'scripts/query-performance-report.ts',
            ].map(async (path) => [
              path,
              createHash('sha256')
                .update(await readFile(path))
                .digest('hex'),
            ]),
          ),
        ),
      },
      null,
      2,
    )}\n`,
  );
});

async function homeReady(page: Page) {
  await expect(page.getByRole('heading', { name: 'MiniMax H3', exact: true })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'MiniMax H3', exact: true })).toBeEnabled();
  await expect
    .poll(() =>
      page
        .locator('video')
        .first()
        .evaluate((video) => (video instanceof HTMLVideoElement ? video.readyState : 0)),
    )
    .toBeGreaterThanOrEqual(2);
}

async function modelsReady(page: Page) {
  await expect(page.getByRole('searchbox')).toBeEnabled();
  await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(10);
}

async function walletReady(page: Page) {
  await expect(page.getByRole('heading', { name: 'Wallet', exact: true })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Balance', exact: true })).toContainText(
    '123.4567 Credits',
  );
  await expect(page.getByRole('button', { name: '$20.00', exact: true })).toBeEnabled();
  await expect(page.getByRole('textbox', { name: 'Amount (USD)', exact: true })).toHaveValue('');
  await expect(page.getByRole('heading', { name: 'Payment method', exact: true })).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: 'Stripe (Visa, Mastercard)', exact: true }),
  ).toHaveCount(0);
}

for (let sample = 1; sample <= 20; sample++) {
  test(`performance public home cold and return ${sample}`, async ({ page }, info) => {
    expect(process.env.ONEASTER_E2E_MODE).not.toBe('development');
    const content = await page.request.post('/__content-control', {
      data: { reset: true, heroBackground: true },
    });
    expect(content.ok()).toBe(true);
    await installPerformanceObserver(page);
    const observer = observeRequests(page);
    try {
      const cold = await captureStage(page, observer, {
        name: 'home-cold',
        action: () => page.goto('/', { waitUntil: 'domcontentloaded' }),
        ready: () => homeReady(page),
        kind: 'document',
      });
      await page
        .getByRole('region', { name: 'Popular models', exact: true })
        .getByRole('link', { name: 'View all models', exact: true })
        .click();
      await modelsReady(page);
      const returning = await captureStage(page, observer, {
        name: 'home-return',
        action: () => page.getByRole('banner').getByRole('link', { name: 'OneAster home' }).click(),
        ready: () => homeReady(page),
        kind: 'interaction',
      });
      await savePerformanceSample(info, `home-${sample}`, { cold, returning });
    } finally {
      observer.stop();
    }
  });

  test(`performance public models cold and return ${sample}`, async ({ page }, info) => {
    const reset = await page.request.post('/__content-control', {
      data: { reset: true, heroBackground: true },
    });
    expect(reset.ok()).toBe(true);
    await installPerformanceObserver(page);
    const observer = observeRequests(page);
    try {
      const cold = await captureStage(page, observer, {
        name: 'models-cold',
        action: () => page.goto('/models', { waitUntil: 'domcontentloaded' }),
        ready: () => modelsReady(page),
        kind: 'document',
      });
      await page.getByRole('banner').getByRole('link', { name: 'OneAster home' }).click();
      await homeReady(page);
      const returning = await captureStage(page, observer, {
        name: 'models-return',
        action: () =>
          page
            .getByRole('region', { name: 'Popular models', exact: true })
            .getByRole('link', { name: 'View all models', exact: true })
            .click(),
        ready: () => modelsReady(page),
        kind: 'interaction',
      });
      await savePerformanceSample(info, `models-${sample}`, { cold, returning });
    } finally {
      observer.stop();
    }
  });

  test(`performance wallet cold return and amount sequences ${sample}`, async ({
    page,
    browser,
    baseURL,
    watchStylesheets,
  }, info) => {
    const credentials = await signInForTest(page);
    const context = await browser.newContext({
      baseURL,
      storageState: await page.context().storageState(),
      viewport: { width: 1440, height: 1000 },
    });
    watchStylesheets(context);
    const measured = await context.newPage();
    await installPerformanceObserver(measured);
    const observer = observeRequests(measured);
    try {
      const before = await controlStripe(measured.request, credentials);
      const authBefore = await controlAuthTest(measured.request, credentials);
      const cold = await captureStage(measured, observer, {
        name: 'wallet-cold',
        action: () => measured.goto('/console/billing', { waitUntil: 'domcontentloaded' }),
        ready: () => walletReady(measured),
        kind: 'document',
      });
      const afterCold = await controlStripe(measured.request, credentials);
      const nav = measured.getByRole('navigation', { name: 'Workspace navigation', exact: true });
      await nav.getByRole('link', { name: 'API keys', exact: true }).click();
      await expect(
        measured.getByRole('button', { name: 'Create API key', exact: true }),
      ).toBeEnabled();
      const returning = await captureStage(measured, observer, {
        name: 'wallet-return',
        action: () => nav.getByRole('link', { name: 'Add credits', exact: true }).click(),
        ready: () => walletReady(measured),
        kind: 'interaction',
      });
      const afterReturn = await controlStripe(measured.request, credentials);
      const card = measured.getByRole('button', { name: 'Stripe (Visa, Mastercard)', exact: true });
      const clickTimes: { amount: string; atMs: number }[] = [];
      const sequence = await captureStage(measured, observer, {
        name: 'amount-250ms-10-20-50',
        action: async () => {
          const started = performance.now();
          for (const amount of ['$10.00', '$20.00', '$50.00']) {
            if (amount === '$50.00')
              await observeVisibleQuote(card, {
                name: 'amount-250ms-10-20-50',
                amount,
              });
            await measured.getByRole('button', { name: amount, exact: true }).click();
            clickTimes.push({ amount, atMs: performance.now() - started });
            await measured.waitForTimeout(250);
          }
        },
        ready: () => card.getByText('$50.00', { exact: true }).waitFor({ state: 'visible' }),
        kind: 'interaction',
      });
      expect(sequence.browserVisibleReadyMs).not.toBeNull();
      const afterSequence = await controlStripe(measured.request, credentials);
      const rapidTimes: { amount: string; atMs: number }[] = [];
      const rapid = await captureStage(measured, observer, {
        name: 'amount-80ms-100-20-50',
        action: async () => {
          const started = performance.now();
          for (const amount of ['$100.00', '$20.00', '$50.00']) {
            if (amount === '$50.00')
              await observeVisibleQuote(card, {
                name: 'amount-80ms-100-20-50',
                amount,
              });
            await measured.getByRole('button', { name: amount, exact: true }).click();
            rapidTimes.push({ amount, atMs: performance.now() - started });
            await measured.waitForTimeout(80);
          }
        },
        ready: () => card.getByText('$50.00', { exact: true }).waitFor({ state: 'visible' }),
        kind: 'interaction',
      });
      expect(rapid.browserVisibleReadyMs).not.toBeNull();
      const afterRapid = await controlStripe(measured.request, credentials);
      expect(afterRapid.metrics.payCount).toBe(0);
      expect(afterRapid.orders).toHaveLength(0);
      await savePerformanceSample(info, `wallet-${sample}`, {
        cold,
        returning,
        sequence: { ...sequence, clickTimes },
        rapid: { ...rapid, clickTimes: rapidTimes },
        stripeSnapshots: { before, afterCold, afterReturn, afterSequence, afterRapid },
        authSnapshots: {
          before: authBefore,
          after: await controlAuthTest(measured.request, credentials),
        },
      });
    } finally {
      observer.stop();
      await context.close();
    }
  });
}
