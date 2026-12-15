import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { expect, test as base, type Page, type TestInfo } from '@playwright/test';
import { readRealAccount } from '../../scripts/real-service-e2e/config';
import { readRealPublication, type RealPublication } from './service-publication';
import {
  observeRealBrowser,
  preventRealGeneration,
  preventRealPayments,
} from './browser-diagnostics';
import { applicationAlerts } from './application-alerts';

interface Evidence {
  publication: Omit<RealPublication, 'config'> | null;
  steps: { name: string; pathname: string; screenshot: string }[];
  diagnostics: string[];
  documentationModels: { slug: string; present: boolean; variants: number }[];
}

function safePath(value: string) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol)) return url.protocol;
  return `${url.origin}${url.pathname}`;
}

export class RealServiceJourney {
  constructor(
    readonly publication: RealPublication,
    private readonly evidence: Evidence,
    private readonly info: TestInfo,
  ) {}

  get locale() {
    return this.publication.language.code;
  }

  path(path = '') {
    return `/${this.locale}${path}`;
  }

  documentationModel(entry: Evidence['documentationModels'][number]) {
    this.evidence.documentationModels.push(entry);
  }

  get documentationSummary() {
    return {
      documentedModels: this.evidence.documentationModels.filter((entry) => entry.present).length,
      observedVariants: this.evidence.documentationModels.reduce(
        (count, model) => count + model.variants,
        0,
      ),
    };
  }

  async visit(page: Page, path: string, label: string) {
    await base.step(label, async () => {
      const response = await page.goto(this.path(path));
      expect(response?.ok(), 'Real application navigation must succeed').toBe(true);
      await expect(page.locator('html')).toHaveAttribute(
        'lang',
        this.publication.language.htmlLang,
      );
      await expect(page.locator('html')).toHaveAttribute(
        'dir',
        this.publication.language.direction,
      );
      await expect(page.getByRole('main')).toBeVisible();
      await expect(page.getByRole('heading', { level: 1 })).not.toBeEmpty();
      await this.checkpoint(page, label);
    });
  }

  async checkpoint(page: Page, label: string) {
    await page.evaluate(() => document.fonts.ready.then(() => null));
    const name = `${String(this.evidence.steps.length + 1).padStart(2, '0')}-${label.replaceAll(/[^a-z0-9-]/gi, '-')}.png`;
    const screenshot = this.info.outputPath(name);
    const masks = [
      page.locator('input[name="username"], input[type="password"], [data-secret]'),
      page.locator('[role="dialog"] code'),
    ];
    if (new URL(page.url()).pathname.endsWith('/console/keys')) masks.push(page.locator('code'));
    if (process.env.ONEASTER_REAL_ACCOUNT_FILE)
      masks.push(page.getByText(readRealAccount().username, { exact: true }));
    await page.screenshot({
      path: screenshot,
      fullPage: true,
      animations: 'disabled',
      mask: masks,
    });
    this.evidence.steps.push({ name: label, pathname: safePath(page.url()), screenshot });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
      'The page must fit its viewport; wide tables must scroll inside their container',
    ).toBeLessThanOrEqual(2);
  }

  async login(page: Page, destination: string) {
    await this.visit(page, `/login?next=${encodeURIComponent(destination)}`, 'login-form');
    const account = readRealAccount();
    await page.locator('input[name="username"]').fill(account.username);
    await page.locator('input[name="password"]').fill(account.password);
    await page.locator('form button[type="submit"]').click();
    const target = new URL(this.path(destination), this.publication.config.appOrigin);
    await expect(page).toHaveURL(
      (url) =>
        url.pathname === target.pathname &&
        url.search === target.search &&
        url.hash === target.hash,
    );
    await expect(page.getByRole('main')).toBeVisible();
    await expect.poll(() => page.getByRole('alert').evaluateAll(applicationAlerts)).toEqual([]);
    await this.checkpoint(page, 'authenticated');
  }
}

export const test = base.extend<{ real: RealServiceJourney }>({
  real: async ({ page, context }, runJourney, info) => {
    const evidence: Evidence = {
      publication: null,
      steps: [],
      diagnostics: [],
      documentationModels: [],
    };
    const stopObserving = observeRealBrowser(context, page, evidence.diagnostics);
    const removeGenerationGuard = await preventRealGeneration(context, evidence.diagnostics);
    const removePaymentGuard = await preventRealPayments(context, evidence.diagnostics);
    try {
      const locale: unknown = info.project.metadata.locale;
      if (typeof locale !== 'string') throw new Error('The real service project needs a locale');
      const publication = await readRealPublication(locale);
      const { config: _config, ...summary } = publication;
      evidence.publication = summary;
      const journey = new RealServiceJourney(publication, evidence, info);
      try {
        await runJourney(journey);
      } finally {
        if (info.status !== info.expectedStatus && !page.isClosed())
          await journey.checkpoint(page, 'failure').catch(() => {});
      }
    } finally {
      stopObserving();
      await removePaymentGuard();
      await removeGenerationGuard();
      const evidencePath = info.outputPath('evidence.json');
      await mkdir(dirname(evidencePath), { recursive: true });
      await writeFile(evidencePath, JSON.stringify(evidence, null, 2));
      await info.attach('real-service-evidence', {
        path: evidencePath,
        contentType: 'application/json',
      });
    }
    expect(evidence.diagnostics, 'Real browser JavaScript and resource diagnostics').toEqual([]);
  },
});

export { expect } from '@playwright/test';
