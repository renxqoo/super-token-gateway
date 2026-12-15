import type { Page } from '@playwright/test';

export async function selectKeyModels(page: Page, models: string[]) {
  const dialog = page.getByRole('dialog');
  const specific = dialog.locator('#core-key-models');
  if ((await specific.getAttribute('aria-pressed')) !== 'true') {
    await specific.click();
  }
  for (const model of models) {
    await dialog.locator('#core-key-model-search').fill(model);
    await dialog.getByRole('checkbox', { name: model, exact: true }).check();
  }
  await dialog.locator('#core-key-model-search').fill('');
}
