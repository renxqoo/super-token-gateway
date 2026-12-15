import { expect, test } from './support/auth-fixture';

const widgetScript = `
window.turnstile = {
  render(container, options) {
    const widget = document.createElement('div');
    widget.id = 'test-widget-' + crypto.randomUUID();
    const complete = document.createElement('button');
    complete.type = 'button';
    complete.textContent = 'Complete security verification';
    complete.onclick = () => {
      options.callback('e2e-' + options.action + '-' + crypto.randomUUID());
      complete.textContent = 'Verification passed';
    };
    const expire = document.createElement('button');
    expire.type = 'button';
    expire.textContent = 'Expire verification';
    expire.onclick = options['expired-callback'];
    widget.append(complete, expire);
    container.append(widget);
    return widget.id;
  },
  remove(id) { document.getElementById(id)?.remove(); }
};
`;

test.beforeEach(async ({ page }) => {
  await page.route(
    'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit',
    (route) => route.fulfill({ contentType: 'application/javascript', body: widgetScript }),
  );
});

test('login requires verification again after expiry and after an incorrect password', async ({
  page,
  auth,
}) => {
  await page.goto('/login');
  await page.getByLabel('Username', { exact: true }).fill(auth.credentials.username);
  await page.getByLabel('Password', { exact: true }).fill('wrong-password');
  const submit = page.getByRole('button', { name: 'Log in', exact: true });
  await expect(submit).toBeDisabled();
  await page.getByLabel('Password', { exact: true }).press('Enter');
  expect(await auth.control()).toMatchObject({ loginCount: 0 });
  await page.getByRole('button', { name: 'Complete security verification' }).click();
  await expect(submit).toBeEnabled();
  await page.getByRole('button', { name: 'Expire verification' }).click();
  await expect(submit).toBeDisabled();
  await page.getByRole('button', { name: 'Complete security verification' }).click();
  await submit.click();
  await expect(page.locator('form [role="alert"]')).toBeVisible();
  await expect(submit).toBeDisabled();
  await expect(page.getByLabel('Password', { exact: true })).toHaveValue('wrong-password');
  await page.getByLabel('Password', { exact: true }).fill(auth.credentials.password);
  await page.getByRole('button', { name: 'Complete security verification' }).click();
  await submit.click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/console$/);
});

test('registering and then logging in requires separate verification tokens', async ({
  page,
  auth,
  context,
}) => {
  await page.goto('/register');
  const username = `new_${auth.credentials.username}`;
  await page.getByLabel('Username', { exact: true }).fill(username);
  await page.getByLabel('Password', { exact: true }).fill(auth.credentials.password);
  await expect(page.getByRole('button', { name: 'Create account', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Complete security verification' }).click();
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/login(?:\?|$)/);
  expect((await context.cookies()).some((cookie) => cookie.name.includes('oneaster-session'))).toBe(
    false,
  );
  await expect(page.getByLabel('Username', { exact: true })).toHaveValue(username);
  await expect(page.getByRole('button', { name: 'Log in', exact: true })).toBeDisabled();
  await page.getByLabel('Password', { exact: true }).fill(auth.credentials.password);
  await page.getByRole('button', { name: 'Complete security verification' }).click();
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/console(?:\?|$)/);
});

test('the real Server Action rejects a forged token even when the browser enables the button', async ({
  page,
  auth,
}) => {
  await page.goto('/login');
  await page.getByLabel('Username', { exact: true }).fill(auth.credentials.username);
  await page.getByLabel('Password', { exact: true }).fill(auth.credentials.password);
  await page.getByRole('button', { name: 'Complete security verification' }).click();
  await page.route('**/login', async (route) => {
    const request = route.request();
    if (request.method() === 'POST' && request.headers()['next-action']) {
      const body = request.postData();
      if (!body) throw new Error('Missing Server Action body');
      await route.continue({ postData: body.replace(/e2e-login-[a-f0-9-]+/g, 'forged-token') });
    } else await route.continue();
  });
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(page.getByRole('form').getByRole('alert')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Log in', exact: true })).toBeDisabled();
  expect(await auth.control()).toMatchObject({ loginCount: 0 });
});

test('script failure provides retry while keeping the narrow RTL form usable', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.route(
    'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit',
    (route) => route.abort(),
  );
  await page.goto('/ar/login');
  await expect(page.locator('form [role="alert"]')).toBeVisible();
  await expect(page.locator('form button[type="submit"]')).toBeDisabled();
  await expect(page.locator('input[name="username"]')).toBeEnabled();
  await page.unroute('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit');
  await page.route(
    'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit',
    (route) => route.fulfill({ contentType: 'application/javascript', body: widgetScript }),
  );
  await page.getByRole('button', { name: 'المحاولة مجددًا' }).click();
  await page.getByRole('button', { name: 'Complete security verification' }).click();
  await expect(page.locator('form button[type="submit"]')).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});
