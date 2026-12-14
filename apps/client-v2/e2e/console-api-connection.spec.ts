import { test, expect } from './support/auth-fixture';

test('SDK integration exposes and copies the configured public API origins', async ({
  page,
  context,
  auth,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await auth.login('/console/keys');
  const card = page.getByRole('region', { name: 'API integration', exact: true });
  await expect(card.getByRole('textbox', { name: 'OpenAI API', exact: true })).toHaveValue(
    'https://api.oneaster.test/v1',
  );
  await expect(
    card.getByRole('textbox', { name: 'Anthropic (Claude) API', exact: true }),
  ).toHaveValue('https://api.oneaster.test');
  for (const path of ['/v1/chat/completions', '/v1/responses', '/v1/messages'])
    await expect(card.getByText(path, { exact: false })).toHaveCount(0);
  await card.getByRole('button', { name: 'Copy OpenAI API', exact: true }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    'https://api.oneaster.test/v1',
  );
  await card.getByRole('button', { name: 'Copy Anthropic (Claude) API', exact: true }).focus();
  await page.keyboard.press('Enter');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    'https://api.oneaster.test',
  );
  await expect(card.getByRole('link', { name: 'Read the documentation' })).toHaveAttribute(
    'href',
    'https://docs.oneaster.ai/en',
  );
  await page.goto('/ar/console/keys');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  const rtlCard = page.getByRole('region', { name: 'التكامل مع API', exact: true });
  const fields = rtlCard.getByRole('textbox');
  await expect(fields).toHaveCount(2);
  await expect(rtlCard.getByRole('link')).toHaveAttribute('href', 'https://docs.oneaster.ai/ar');
});

test('public API URLs remain fully visible on a narrow screen', async ({ page, auth }) => {
  await page.setViewportSize({ width: 320, height: 760 });
  await auth.login('/console/keys');
  const card = page.getByRole('region', { name: 'API integration', exact: true });
  for (const name of ['OpenAI API', 'Anthropic (Claude) API']) {
    const field = card.getByRole('textbox', { name, exact: true });
    await expect(field).toBeVisible();
    await expect
      .poll(() =>
        field.evaluate(
          (element) =>
            element.scrollWidth <= element.clientWidth &&
            element.scrollHeight <= element.clientHeight,
        ),
      )
      .toBe(true);
  }
});
