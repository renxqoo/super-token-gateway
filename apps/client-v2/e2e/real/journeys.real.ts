import type { Locator, Page } from '@playwright/test';
import { test, expect, type RealServiceJourney } from './real-service-fixture';
import { readRealModelUsage } from './service-publication';
import { applicationAlerts } from './application-alerts';
import { readRealPaymentCapabilities } from './billing-readonly';
import { realRecord } from './content-http';

type PublishedUsage = Awaited<ReturnType<typeof readRealModelUsage>>;

function readPublishedUsageExamples(usage: PublishedUsage) {
  const source = usage.generated;
  if (source === null) return null;
  if (!Array.isArray(source.examples) || source.examples.length !== 7)
    throw new Error('The real CMS must generate all seven HTTP language examples');
  expect(new Set(source.examples.map((value: unknown) => realRecord(value).key))).toEqual(
    new Set(['curl', 'go', 'java', 'javascript', 'php', 'python', 'typescript']),
  );
  const languageNames: Record<string, string> = {
    curl: 'cURL',
    go: 'Go',
    java: 'Java',
    javascript: 'JavaScript',
    php: 'PHP',
    python: 'Python',
    typescript: 'TypeScript',
  };
  return source.examples.map((value: unknown) => {
    const example = realRecord(value);
    if (
      typeof example.key !== 'string' ||
      typeof example.language !== 'string' ||
      typeof example.code !== 'string'
    )
      throw new Error('The real CMS returned invalid generated code');
    return { name: languageNames[example.key] ?? example.language, code: example.code };
  });
}

async function expectPublishedUsageExamples(
  detail: Page,
  usage: PublishedUsage,
  labels: { modelCopy: string; integrationLanguage: string },
) {
  const integration = detail.locator('#integration');
  const examples = readPublishedUsageExamples(usage);
  if (examples === null) {
    await expect(integration.locator('pre')).toHaveCount(0);
    await expect(
      integration.getByRole('button', { name: labels.modelCopy, exact: true }),
    ).toHaveCount(0);
    return;
  }
  const languages = integration.getByRole('tablist', {
    name: labels.integrationLanguage,
    exact: true,
  });
  for (const example of examples) {
    const language = languages.getByRole('tab', { name: example.name, exact: true });
    await language.click();
    await expect(language).toHaveAttribute('aria-selected', 'true');
    const code = integration
      .getByRole('tabpanel', { name: example.name, exact: true })
      .locator('pre');
    await expect(code).toHaveCount(1);
    await expect(code).toBeVisible();
    expect(await code.textContent()).toBe(example.code);
    await integration.getByRole('button', { name: labels.modelCopy, exact: true }).click();
    await expect
      .poll(() => detail.evaluate(() => navigator.clipboard.readText()))
      .toBe(example.code);
  }
}

test('published home and language navigation', async ({ page, real }) => {
  await real.visit(page, '', 'home');
  await expect(page.locator('header a[href$="/models"]').first()).toBeAttached();
  const featured = page.locator('#starter-models [data-starter-model]').first();
  await expect(featured).toBeAttached();
  await real.checkpoint(page, 'home-content-ready');
  const alternative = real.publication.locales.find((entry) => entry.code !== real.locale);
  if (!alternative) throw new Error('Language navigation requires another published language');
  const language = page.getByRole('combobox', {
    name: real.publication.labels.language,
    exact: true,
  });
  await expect(language).toBeEnabled();
  await language.selectOption(alternative.code);
  await expect(page).toHaveURL((url) => url.pathname === `/${alternative.code}`);
  await expect(page.locator('html')).toHaveAttribute('lang', alternative.htmlLang);
  await expect(page.locator('html')).toHaveAttribute('dir', alternative.direction);
  await real.checkpoint(page, 'language-navigation');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', alternative.htmlLang);
});

test('published catalog search opens the corresponding model and API integration', async ({
  page,
  context,
  real,
}) => {
  const { model, labels } = real.publication;
  await real.visit(page, '/models', 'catalog');
  const search = page.getByRole('searchbox');
  await expect(search).toBeEnabled();
  await search.fill(model.name);
  await search.press('Enter');
  await expect(page).toHaveURL((url) => url.searchParams.get('search') === model.name);
  const link = page
    .locator(`a[href^="${real.path(`/models/${model.slug}`)}"][target="_blank"]`)
    .first();
  await expect(link).toBeVisible();
  await real.checkpoint(page, 'catalog-search');
  const opened = context.waitForEvent('page');
  await link.click();
  const detail = await opened;
  try {
    await expect(detail).toHaveURL((url) => url.pathname === real.path(`/models/${model.slug}`));
    await expect(detail.getByRole('heading', { level: 1 })).toHaveText(`${model.name} API`);
    expect(await detail.evaluate(() => window.opener === null)).toBe(true);
    await detail
      .locator('.model-detail-header')
      .getByRole('button', { name: labels.modelCopyId, exact: true })
      .click();
    await expect
      .poll(() => detail.evaluate(() => navigator.clipboard.readText()))
      .toBe(model.modelId);
    await real.checkpoint(detail, 'model-overview');
    await detail.locator('.model-detail-header a[href="#integration"]').click();
    const integration = detail.locator('#integration');
    await expect(integration).toBeVisible();
    const usage = await readRealModelUsage(real.publication);
    await expectPublishedUsageExamples(detail, usage, labels);
    await real.checkpoint(
      detail,
      usage.generated !== null ? 'model-api-copy' : 'model-integration-without-code',
    );
  } finally {
    await detail.close();
  }
});

test('real authentication restores the console and reads key filters', async ({ page, real }) => {
  await real.login(page, '/console');
  await expect(page.locator('main dl')).toBeVisible();
  await expect(page.getByRole('table')).toBeVisible();
  await page.reload();
  await expect(page).toHaveURL((url) => url.pathname === real.path('/console'));
  await expect(page.locator('main dl')).toBeVisible();
  await real.checkpoint(page, 'console-session-restored');
  await real.visit(page, '/console/keys', 'keys');
  await expect(page.getByRole('table')).toBeVisible();
  const search = page.getByRole('searchbox');
  await search.fill(`oneaster-real-e2e-absent-${Date.now()}`);
  await search.press('Enter');
  await expect(page.locator('table tbody td[colspan="9"]')).toBeVisible();
  await real.checkpoint(page, 'keys-filter-empty');
});

async function expectRealWallet(main: Locator, real: RealServiceJourney) {
  await expect(
    main.getByRole('heading', { name: real.publication.labels.walletTitle, exact: true }),
  ).toBeVisible();
  const wallet = main.getByRole('group', {
    name: real.publication.labels.walletBalance,
    exact: true,
  });
  await expect(wallet.locator('bdi')).toHaveCount(1);
  await expect(wallet.locator('bdi')).not.toBeEmpty();
}

async function expectReadOnlyBilling(page: Page, real: RealServiceJourney) {
  const capabilities = await readRealPaymentCapabilities(real.publication.config.coreOrigin);
  const payment = real.publication.paymentLabels;
  await real.visit(page, '/console/billing', 'wallet');
  const main = page.getByRole('main');
  await expectRealWallet(main, real);
  const presets = main.getByRole('group', { name: payment.presets, exact: true });
  await expect(presets).toBeVisible();
  const amount = main.getByRole('textbox', { name: payment.amount, exact: true });
  await expect(amount).toHaveValue('');
  const methods = main.getByRole('heading', { name: payment.method, exact: true });
  await expect(methods).toHaveCount(0);
  const preset = new Intl.NumberFormat(real.publication.language.htmlLang, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
  }).format(20);
  await presets.getByRole('button', { name: preset, exact: true }).click();
  await expect(methods).toBeVisible();
  const stablecoins = main.getByRole('button', { name: 'crypto', exact: true });
  const picker = page.getByRole('dialog', { name: payment.selectNetwork, exact: true });
  await expect(picker).toBeHidden();
  if (
    capabilities.enabled &&
    BigInt(capabilities.minAmountUsdCents) <= 2000n &&
    2000n <= BigInt(capabilities.maxAmountUsdCents)
  ) {
    await stablecoins.click();
    await expect(picker.getByRole('button', { name: /^(USDT|USDC) · / }).first()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(picker).toBeHidden();
  } else {
    await expect(
      main.getByRole('button', { name: 'crypto', exact: true, disabled: false }),
    ).toHaveCount(0);
  }
  await expect.poll(() => page.getByRole('alert').evaluateAll(applicationAlerts)).toEqual([]);
  await real.checkpoint(
    page,
    capabilities.enabled ? 'payment-provider-enabled-read-only' : 'payment-provider-disabled',
  );
  return payment;
}

test('real usage, payment capability and account ledger remain readable', async ({
  page,
  real,
}) => {
  await real.login(page, '/console/usage');
  await expect(page.locator('main dl')).toBeVisible();
  await expect(page.getByRole('table')).toBeVisible();
  const filter = page.locator('main form').getByRole('textbox');
  await filter.fill('oneaster-real-e2e-unpublished-model');
  await filter.press('Enter');
  await expect(page.locator('table tbody td[colspan="10"]')).toBeVisible();
  await real.checkpoint(page, 'usage-filter-empty');
  const payment = await expectReadOnlyBilling(page, real);
  await real.visit(page, '/console/billing?tab=orders', 'payment-orders-read-only');
  await expect(page.getByRole('heading', { name: payment.orders, exact: true })).toBeVisible();
  await expect(
    page.getByRole('table').or(page.getByText(payment.empty, { exact: true })),
  ).toBeVisible();
  await expect.poll(() => page.getByRole('alert').evaluateAll(applicationAlerts)).toEqual([]);
  await real.visit(page, '/console/billing/ledger', 'account-ledger');
  await expect(
    page
      .getByRole('table')
      .or(page.getByRole('heading', { name: real.publication.labels.ledgerEmpty, exact: true })),
  ).toBeVisible();
  await expect.poll(() => page.getByRole('alert').evaluateAll(applicationAlerts)).toEqual([]);
});
