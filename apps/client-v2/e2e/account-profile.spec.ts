import { expect, test } from './support/browser-fixture';
import { loginAuthTestUser, signInForTest } from './support/login-auth-test-user';
import { authSessionCookieName } from './support/auth-control';

const profilePath = '/console/profile';
const newPassword = 'local-updated-password';

test('the account menu opens the signed-in profile and changing the password keeps the session usable', async ({
  page,
}) => {
  const credentials = await signInForTest(page, '/console/keys');
  const menu = page.getByRole('button', { name: 'Personal account', exact: true });
  await menu.click();
  const accountMenu = page.getByRole('menu');
  const profileLink = accountMenu.getByRole('menuitem', { name: 'Personal profile', exact: true });
  await expect(profileLink).toBeVisible();
  await expect(accountMenu.getByText('Your user ID', { exact: true })).toHaveCount(0);
  await expect(accountMenu.getByRole('button', { name: 'Copy user ID' })).toHaveCount(0);
  await profileLink.click();
  await expect(page).toHaveURL(profilePath);
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { name: 'Personal profile' })).toBeVisible();
  await expect(main.getByText(credentials.username, { exact: true }).first()).toBeVisible();
  await expect(
    main.locator('dl').getByText(`${credentials.username}@example.test`, { exact: true }),
  ).toBeVisible();
  await expect(main.getByText('Your user ID', { exact: true })).toBeVisible();
  const terms = main.getByRole('term');
  await expect(terms).toHaveCount(4);
  const rowPositions = await terms.evaluateAll((labels) =>
    labels.map((label) => label.getBoundingClientRect().top),
  );
  expect(new Set(rowPositions).size).toBe(4);

  const trigger = main.getByRole('button', { name: 'Change password', exact: true });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Change password', exact: true });
  const form = dialog
    .locator('form')
    .filter({ has: page.getByLabel('Current password', { exact: true }) });
  await expect(form).toHaveAttribute('method', 'post');
  await expect(form.getByRole('button', { name: 'Change password' })).not.toHaveAttribute(
    'formmethod',
    /get/i,
  );
  const before = (await page.context().cookies()).find(
    (cookie) => cookie.name === authSessionCookieName,
  );
  expect(before?.httpOnly).toBe(true);

  await dialog.getByLabel('Current password', { exact: true }).fill(credentials.password);
  await dialog.getByLabel('New password', { exact: true }).fill(newPassword);
  await dialog.getByLabel('Confirm new password', { exact: true }).fill(newPassword);
  await dialog.getByRole('button', { name: 'Change password', exact: true }).click();
  await expect(page.getByText('Password changed', { exact: true })).toBeVisible();
  await expect(dialog).toBeHidden();
  const after = (await page.context().cookies()).find(
    (cookie) => cookie.name === authSessionCookieName,
  );
  expect(after?.httpOnly).toBe(true);
  expect(after?.value).not.toBe(before?.value);
  await page.reload();
  await expect(main.getByRole('heading', { name: 'Personal profile' })).toBeVisible();
  await expect(
    main.locator('dl').getByText(`${credentials.username}@example.test`, { exact: true }),
  ).toBeVisible();

  await menu.click();
  await page.getByRole('menuitem', { name: 'Sign out', exact: true }).click();
  await expect(page).toHaveURL(/\/login(?:\?|$)/);
  await loginAuthTestUser(page, { ...credentials, password: newPassword }, profilePath);
  await expect(main.getByRole('heading', { name: 'Personal profile' })).toBeVisible();
});

test('incorrect current password leaves the signed-in profile available and reports the error', async ({
  page,
}) => {
  await signInForTest(page, profilePath);
  const main = page.getByRole('main');
  await main.getByRole('button', { name: 'Change password', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Change password', exact: true });
  await dialog.getByLabel('Current password', { exact: true }).fill('wrong-password');
  await dialog.getByLabel('New password', { exact: true }).fill(newPassword);
  await dialog.getByLabel('Confirm new password', { exact: true }).fill(newPassword);
  await dialog.getByRole('button', { name: 'Change password', exact: true }).click();
  await expect(dialog.getByRole('alert')).toHaveText('The current password is incorrect.');
  await expect(page).toHaveURL(profilePath);
});

test('the password dialog opens on demand, restores focus on Escape and clears input on reopening', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signInForTest(page, profilePath);
  const trigger = page.getByRole('button', { name: 'Change password', exact: true });
  await expect(page.getByLabel('Current password', { exact: true })).toHaveCount(0);
  await trigger.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Change password', exact: true });
  const currentPassword = dialog.getByLabel('Current password', { exact: true });
  await currentPassword.fill('unsubmitted-password');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();

  await trigger.click();
  await expect(currentPassword).toHaveValue('');
});

test('the server keeps the password form behind client session verification', async ({
  page,
  browser,
  watchStylesheets,
}) => {
  await signInForTest(page, profilePath);
  const context = await browser.newContext({
    javaScriptEnabled: false,
    storageState: await page.context().storageState(),
  });
  watchStylesheets(context);
  try {
    const noScript = await context.newPage();
    const response = await noScript.goto(new URL(profilePath, page.url()).href);
    expect(response?.status()).toBe(200);
    await expect(noScript.locator('input[name="currentPassword"]')).toHaveCount(0);
  } finally {
    await context.close();
  }
});
