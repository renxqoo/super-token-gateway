import { localizedPath } from '../src/lib/localized-path';
import { expect, test } from './support/browser-fixture';

test('the desktop tool grid and illustrations align with the 1280px CLI & MCP design', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 940 });
  await page.goto('/cli-mcp');
  const main = page.getByRole('main');
  const image = main.getByRole('img', { name: /perfume bottle/i });
  await image.scrollIntoViewIfNeeded();
  await image.evaluate((element: HTMLImageElement) => element.decode());
  await page.evaluate(() => document.fonts.ready);
  const start = await main.evaluate((element) => element.getBoundingClientRect().top);
  const grid = main.getByRole('region', { name: /Every OneAster capability/ }).getByRole('article');
  await expect(grid).toHaveCount(6);
  const positions = await grid.evaluateAll((items) =>
    items.map((item) => item.getBoundingClientRect()),
  );
  expect(positions[0].left).toBe(32);
  expect(positions[2].right).toBe(1248);
  expect(positions[2].top).toBe(positions[0].top);
  expect(Math.abs(positions[0].top - start - 887)).toBeLessThan(3);
  const rect = await image.evaluate((element) => element.getBoundingClientRect());
  expect(rect.left).toBe(56);
  expect(rect.width).toBe(546);
  expect(rect.height).toBeCloseTo(341.25);
  expect(Math.abs(rect.top - start - 2604)).toBeLessThan(3);
});

test('copy switches between the selected MCP client, shell install and agent index without stale JSON', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/cli-mcp');
  const setup = page.getByRole('region', { name: 'Installation and setup' });
  const code = setup.locator('pre code').first();
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  await setup.getByRole('button', { name: 'VS Code', exact: true }).click();
  const config = await code.innerText();
  expect(JSON.parse(config)).toMatchObject({
    servers: {
      oneaster: { command: 'npx', env: { ONEASTER_API_KEY: `\${env:ONEASTER_API_KEY}` } },
    },
  });
  await setup.getByRole('button', { name: 'Copy JSON' }).click();
  await expect.poll(clipboard).toBe(config);
  await setup.getByRole('button', { name: 'OneAster CLI (npm / bun)' }).click();
  const commands = await code.innerText();
  expect(commands).toContain('npm install -g @oneaster/cli');
  expect(commands).not.toMatch(/oneaster image|\.zshrc/);
  await setup.getByRole('button', { name: 'Copy commands' }).click();
  await expect.poll(clipboard).toBe(commands);
  await setup.getByRole('button', { name: 'Agent Skill (/llms.txt)' }).click();
  await setup.getByRole('button', { name: /Read the model index/ }).click();
  await setup.getByRole('button', { name: 'Copy commands' }).click();
  await expect.poll(clipboard).toBe('curl -s https://oneaster.ai/llms.txt');
});

test('closing the workflow illustration with Escape returns focus to its preview button', async ({
  page,
}) => {
  await page.goto('/cli-mcp');
  const trigger = page.getByRole('button', { name: /Preview illustration.*atrium/ });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Preview illustration' });
  await expect(dialog.getByRole('img', { name: /atrium/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});

for (const locale of ['en', 'zh', 'ar']) {
  test(`narrow ${locale} terminal keeps commands left to right without widening the page`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(localizedPath(locale, '/cli-mcp'));
    await expect(page.locator('html')).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');
    const main = page.getByRole('main');
    await main.getByRole('button', { name: 'Windsurf', exact: true }).click();
    const code = main.locator('pre').first();
    await expect(code).toContainText('@oneaster/mcp-server');
    await expect(code).toHaveCSS('direction', 'ltr');
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
  });
}
