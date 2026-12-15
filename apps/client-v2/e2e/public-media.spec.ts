import { test, expect } from './support/auth-fixture';

for (const kind of ['image', 'video'] as const) {
  test(`anonymous ${kind} edits the real form and requests login only on Generate`, async ({
    page,
  }) => {
    const privateRequests: string[] = [];
    page.on('request', (request) => {
      if (
        /^\/api\/(?:playground(?:\/|$)|(?:media-studio|studio)\/)/.test(
          new URL(request.url()).pathname,
        )
      )
        privateRequests.push(request.url());
    });
    await page.goto(`/models/media-${kind}-v1#studio`);
    const studio = page.locator('#studio');
    const prompt = studio.getByRole('textbox', { name: 'Prompt', exact: true });
    const generate = studio.getByRole('button', { name: /^Generate\b/ });
    await expect(prompt).toBeEnabled();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(generate).toBeDisabled();
    await prompt.fill('A bright sky');
    await studio.getByRole('combobox', { name: 'Aspect Ratio', exact: true }).selectOption('16:9');
    if (kind === 'video') {
      await expect(studio.getByRole('combobox', { name: 'Resolution', exact: true })).toBeEnabled();
      await expect(studio.getByRole('combobox', { name: 'Duration', exact: true })).toBeEnabled();
      await studio.getByRole('combobox', { name: 'Duration', exact: true }).selectOption('10');
    }
    await generate.click();
    const dialog = page.getByRole('dialog', { name: 'Sign in to run this model', exact: true });
    await expect(dialog).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`^https?://[^/]+/models/media-${kind}-v1#studio$`));
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(generate).toBeFocused();
    await expect(prompt).toHaveValue('A bright sky');
    await expect(studio.getByRole('combobox', { name: 'Aspect Ratio', exact: true })).toHaveValue(
      '16:9',
    );
    if (kind === 'video')
      await expect(studio.getByRole('combobox', { name: 'Duration', exact: true })).toHaveValue(
        '10',
      );
    expect(privateRequests).toEqual([]);
    await generate.click();
    await dialog.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page).toHaveURL(
      new RegExp(`/login\\?next=%2Fmodels%2Fmedia-${kind}-v1%23studio$`),
    );
  });
}
