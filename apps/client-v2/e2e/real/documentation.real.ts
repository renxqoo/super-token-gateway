import type { Page } from '@playwright/test';
import { test, expect, type RealServiceJourney } from './real-service-fixture';
import { readRealContent, readRealModelSlugs } from './service-publication';
import { nativeReference } from './native-reference';
import { realRecord } from './content-http';

test('every published English model omits the supplementary API documentation block', async ({
  page,
  real,
}) => {
  const slugs = await readRealModelSlugs(real.publication);
  expect(slugs.length, 'The real catalog must publish model subjects').toBeGreaterThan(0);
  test.setTimeout(slugs.length * 30000);
  for (const slug of slugs) {
    await test.step(`Published model ${slug}`, () => checkModel(page, real, slug));
  }
  const counts = real.documentationSummary;
  expect(
    counts.documentedModels,
    'The real release must publish model documentation',
  ).toBeGreaterThan(0);
  expectedCount(counts.documentedModels, 'ONEASTER_REAL_EXPECTED_DOCUMENTED_MODELS');
  expectedCount(counts.observedVariants, 'ONEASTER_REAL_EXPECTED_OBSERVED_VARIANTS');
});

async function checkModel(page: Page, real: RealServiceJourney, slug: string) {
  const result = await readRealContent(real.publication, `/v1/public/models/${slug}`);
  const source = realRecord(result.model);
  const response = await page.goto(real.path(`/models/${slug}`));
  expect(response?.ok(), 'The unique published model route must succeed').toBe(true);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(String(source.title));
  const duplicateIds = await page.locator('[id]').evaluateAll((elements) => {
    const seen = new Set<string>();
    return elements.flatMap(({ id }) => {
      if (!id) return [];
      if (seen.has(id)) return [id];
      seen.add(id);
      return [];
    });
  });
  expect(duplicateIds, 'Mounted model sections must have unique anchor identifiers').toEqual([]);
  await expect(
    page.locator(
      '#model-playground, #model-parameters, a[href="#model-playground"], a[href="#model-parameters"]',
    ),
  ).toHaveCount(0);
  await expect(
    page.locator('#model-documentation-title, #model-variants, #model-sources, #model-examples'),
  ).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Copy page content', exact: true })).toHaveCount(0);
  const documentation = nativeReference(source, real.publication.config.contentOrigin);
  if (documentation === null || documentation === undefined) {
    real.documentationModel({ slug, present: false, variants: 0 });
    await real.checkpoint(page, `${slug}-without-documentation`);
    return;
  }
  real.documentationModel({ slug, present: true, variants: documentation.variants.length });

  await real.checkpoint(page, `${slug}-without-supplementary-documentation`);
}

function expectedCount(actual: number, key: string) {
  const configured = process.env[key];
  if (configured === undefined) return;
  if (!/^[1-9]\d*$/.test(configured)) throw new Error(`${key} must be a positive integer`);
  expect(actual, `Release count supplied independently through ${key}`).toBe(Number(configured));
}
