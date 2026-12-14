import { expect, test } from './support/browser-fixture';

test('pricing filters combine category and provider search and clear back to published prices', async ({
  page,
}) => {
  await page.goto('/pricing');
  await page.getByRole('searchbox').fill('  media fixture provider  ');
  const rates = page.locator('#model-rates');
  await expect(rates.getByRole('link', { name: 'Image task fixture', exact: true })).toBeVisible();
  await expect(rates.getByRole('link', { name: 'MiniMax M3.1 Flash', exact: true })).toHaveCount(0);
  await page.getByRole('tab', { name: 'Text', exact: true }).click();
  await expect(rates.getByRole('link', { name: 'Image task fixture', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Clear all filters' }).click();
  const language = rates
    .getByRole('row')
    .filter({ has: page.getByRole('link', { name: 'MiniMax M3.1 Flash', exact: true }) });
  await expect(language).toContainText('$1.00 / $2.00');
  await expect(language).toContainText('Text LLM · per 1M tokens');
  await expect(language).toContainText('1M tokens');
  await expect(page.getByRole('link', { name: 'Get an API key' }).first()).toHaveAttribute(
    'href',
    '/login?next=%2Fconsole%2Fkeys',
  );
});
