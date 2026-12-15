import { registrationEmailTestAgent } from '../scripts/auth-e2e/registration-email-fixture';
import { controlAuthTest } from './support/auth-control';
import { expect, test } from './support/auth-fixture';

test.use({ userAgent: registrationEmailTestAgent });

test('an email code goes through the registration BFF, binds the mailbox and allows normal login', async ({
  page,
  auth,
}) => {
  const username = `n${auth.credentials.username}`;
  const { password } = auth.credentials;
  const email = `${username}+signup@example.test`;
  await page.goto('/register');
  await page.getByLabel('Username', { exact: true }).fill(username);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByLabel('Email address', { exact: true }).fill(email);
  await page.getByRole('button', { name: 'Send code', exact: true }).click();
  await expect(page.getByText('Verification code sent.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /Send again in \d+s/ })).toBeDisabled();

  const { registrationCode } = await auth.control({ readRegistrationEmail: email });
  if (!registrationCode) throw new Error('The isolated mailbox did not receive a code');
  const code = page.getByLabel('Verification code', { exact: true });
  const submit = page.getByRole('button', { name: 'Create account', exact: true });
  await code.fill(registrationCode.replace(/^a/, 'b'));
  await submit.click();
  await expect(
    page.getByText('That code is incorrect or has expired. Check the code or request a new one.'),
  ).toBeVisible();
  await expect(page.getByLabel('Email address', { exact: true })).toHaveValue(email);

  await code.fill(registrationCode.toUpperCase());
  await submit.click();
  await expect(page).toHaveURL(/\/login\?next=%2Fconsole$/);
  await expect(page.getByLabel('Username', { exact: true })).toHaveValue(username);
  expect(await controlAuthTest(page.request, { username, password })).toMatchObject({
    registrationEmail: email,
    loginCount: 0,
  });

  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(page).toHaveURL(/\/console$/);
});

for (const destination of ['login', 'language'] as const) {
  test(`leaving registration for ${destination} cancels sending while the next page is still loading`, async ({
    page,
  }) => {
    const holdMail = Promise.withResolvers<void>();
    const holdLogin = Promise.withResolvers<void>();
    await page.route('**/api/auth/register/email-code', async (route) => {
      await holdMail.promise;
      if (!route.request().failure()) {
        await route.fulfill({ json: { ok: true, data: null } }).catch(() => {});
      }
    });
    const path = destination === 'login' ? '/login' : '/ar/register';
    await page.route(
      (url) => url.pathname === path,
      async (route) => {
        await holdLogin.promise;
        await route.continue();
      },
    );
    try {
      await page.goto('/register');
      await page.getByLabel('Email address', { exact: true }).fill('abandoned@example.test');
      const mail = page.waitForRequest((request) =>
        request.url().endsWith('/api/auth/register/email-code'),
      );
      await page.getByRole('button', { name: 'Send code', exact: true }).click();
      const request = await mail;
      await expect(page.getByRole('button', { name: 'Sending…', exact: true })).toBeDisabled();
      const cancelled = page.waitForEvent('requestfailed', {
        predicate: (failed) => failed === request,
        timeout: 6000,
      });
      const navigating = page.waitForRequest(
        (navigation) => new URL(navigation.url()).pathname === path,
      );
      if (destination === 'login')
        await page.getByRole('link', { name: 'Log in', exact: true }).last().click();
      else await page.getByRole('combobox', { name: 'Language', exact: true }).selectOption('ar');
      await navigating;
      await cancelled;
      expect(request.failure()?.errorText).toContain('ABORTED');
      await expect(page.getByLabel('Email address', { exact: true })).toBeVisible();
      await expect(page.getByText('Verification code sent.')).toHaveCount(0);
      holdLogin.resolve();
      await expect(page).toHaveURL(
        destination === 'login' ? /\/login\?next=%2Fconsole$/ : /\/ar\/register$/,
      );
    } finally {
      holdMail.resolve();
      holdLogin.resolve();
    }
  });
}
