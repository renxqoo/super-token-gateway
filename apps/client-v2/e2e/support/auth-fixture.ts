import { createHash } from 'node:crypto';
import { test as base, expect } from './browser-fixture';
import type { Page } from '@playwright/test';
import { controlAuthTest } from './auth-control';
import type { AuthTestCredentials, AuthTestSettings } from './auth-control';
import { loginAuthTestUser } from './login-auth-test-user';

interface AuthTestDriver {
  credentials: AuthTestCredentials;
  control(settings?: AuthTestSettings): ReturnType<typeof controlAuthTest>;
  login(target?: string): Promise<void>;
}

function createDriver(page: Page, credentials: AuthTestCredentials): AuthTestDriver {
  return {
    credentials,
    control: (settings) => controlAuthTest(page.request, credentials, settings),
    login: (target) => loginAuthTestUser(page, credentials, target),
  };
}

export const test = base.extend<{ auth: AuthTestDriver }>({
  auth: async ({ page }, runFixture, info) => {
    const username = `e2e${createHash('sha256').update(`${info.testId}:${info.workerIndex}`).digest('hex').slice(0, 12)}`;
    const driver = createDriver(page, { username, password: 'local-browser-password' });
    await driver.control({ reset: true });
    await runFixture(driver);
  },
});

export { expect };
