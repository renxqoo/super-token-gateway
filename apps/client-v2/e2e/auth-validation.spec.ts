import { expect, test } from './support/auth-fixture';

for (const mode of ['login', 'register'] as const) {
  test(`${mode} success does not flash an empty-password error while navigation is delayed`, async ({
    page,
    auth,
  }) => {
    const release = Promise.withResolvers<void>();
    const navigation = Promise.withResolvers<void>();
    const destination = mode === 'login' ? '/console' : '/login';
    await page.route(`**${destination}**`, async (route) => {
      const request = route.request();
      if (request.method() === 'GET' && request.headers().rsc === '1') {
        navigation.resolve();
        await release.promise;
      }
      await route.continue();
    });
    try {
      await page.goto(`/${mode}`);
      await page
        .getByLabel('Username', { exact: true })
        .fill(mode === 'login' ? auth.credentials.username : `new_${auth.credentials.username}`);
      await page.getByLabel('Password', { exact: true }).fill(auth.credentials.password);
      await page
        .getByRole('button', { name: mode === 'login' ? 'Log in' : 'Create account', exact: true })
        .click();
      await navigation.promise;
      await expect(page.getByLabel('Password', { exact: true })).toHaveValue('');
      await expect(
        page.getByRole('button', {
          name: mode === 'login' ? 'Logging in…' : 'Creating account…',
          exact: true,
        }),
      ).toBeDisabled();
      await expect(page.getByRole('form')).toHaveAttribute('aria-busy', 'true');
      await expect(page.locator('form [role="alert"]')).toHaveCount(0);
      await expect(page.getByLabel('Password', { exact: true })).not.toHaveAttribute(
        'aria-invalid',
        'true',
      );
    } finally {
      release.resolve();
    }
    await expect(page).toHaveURL(new RegExp(`${destination}(?:\\?|$)`));
    if (mode === 'register') {
      await expect(page.getByLabel('Username', { exact: true })).toHaveValue(
        `new_${auth.credentials.username}`,
      );
    }
  });

  test(`${mode} network failure restores the button and allows another attempt`, async ({
    page,
    auth,
  }) => {
    await page.goto(`/${mode}`);
    const username =
      mode === 'login' ? auth.credentials.username : `new_${auth.credentials.username}`;
    await page.getByLabel('Username', { exact: true }).fill(username);
    await page.getByLabel('Password', { exact: true }).fill(auth.credentials.password);
    let interrupted = false;
    await page.route(`**/${mode}**`, async (route) => {
      const request = route.request();
      if (!interrupted && request.method() === 'POST' && request.headers()['next-action']) {
        interrupted = true;
        await route.abort('failed');
      } else await route.continue();
    });
    const submit = page.getByRole('button', {
      name: mode === 'login' ? 'Log in' : 'Create account',
      exact: true,
    });
    await submit.click();
    await expect(page.getByRole('form').getByRole('alert')).toBeVisible();
    await expect(submit).toBeEnabled();
    await expect(page.getByRole('form')).toHaveAttribute('aria-busy', 'false');
    await expect(page.getByLabel('Password', { exact: true })).toHaveValue(
      auth.credentials.password,
    );
    await submit.click();
    await expect(page).toHaveURL(
      mode === 'login' ? /^https?:\/\/[^/]+\/console$/ : /^https?:\/\/[^/]+\/login(?:\?|$)/,
    );
  });
}

test('login username Unicode character overflow identifies the field before credentials are submitted', async ({
  page,
  auth,
}) => {
  await page.goto('/login');
  await page.getByLabel('Username', { exact: true }).fill('😀'.repeat(21));
  await page.getByLabel('Password', { exact: true }).fill(auth.credentials.password);
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(page.getByLabel('Username', { exact: true })).toHaveAttribute(
    'aria-invalid',
    'true',
  );
  await expect(page.getByLabel('Username', { exact: true })).toBeFocused();
  await expect(page.getByLabel('Password', { exact: true })).toHaveValue(auth.credentials.password);
  expect(await auth.control()).toMatchObject({ loginCount: 0 });
});

test('registration blocks whitespace and short Unicode passwords, then signs in with eight numeric characters', async ({
  page,
  auth,
}) => {
  await page.goto('/register');
  const username = page.getByLabel('Username', { exact: true });
  const password = page.getByLabel('Password', { exact: true });
  const submit = page.getByRole('button', { name: 'Create account', exact: true });
  await username.fill(' reader ');
  await password.fill(auth.credentials.password);
  await submit.click();
  await expect(username).toHaveAttribute('aria-invalid', 'true');
  await expect(username).toBeFocused();
  await expect(username).toHaveValue(' reader ');
  await username.fill(`new_${auth.credentials.username}`);
  for (const invalid of ['short', '密'.repeat(7), '1234567', '１２３４５６７']) {
    await password.fill(invalid);
    await submit.click();
    await expect(password).toHaveAttribute('aria-invalid', 'true');
    await expect(password).toBeFocused();
    await expect(page).toHaveURL(/^https?:\/\/[^/]+\/register$/);
  }
  await password.fill('😀'.repeat(129));
  await submit.click();
  await expect(password).toHaveAttribute('aria-invalid', 'true');
  await expect(password).toBeFocused();
  await password.fill('12345678');
  await expect(page.locator('form [role="alert"]')).toHaveCount(0);
  await submit.click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/login(?:\?|$)/);
  await password.fill('12345678');
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/console$/);
});

test('registration accepts exactly twenty Unicode username characters and 128 Unicode password characters', async ({
  page,
}) => {
  const username = `${'用'.repeat(12)}${Date.now().toString().slice(-8)}`;
  const password = '😀'.repeat(128);
  await page.goto('/register');
  await page.getByLabel('Username', { exact: true }).fill(username);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/login(?:\?|$)/);
  await expect(page.getByLabel('Username', { exact: true })).toHaveValue(username);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/console$/);
});
