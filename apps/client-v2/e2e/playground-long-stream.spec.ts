import { test, expect } from './support/auth-fixture';

const path = '/models/minimax-m3-1-flash#studio';

test('long native SSE replies reach the browser without losing the tail', async ({
  page,
  auth,
}) => {
  await auth.login(path);
  const trial = page.locator('#studio');
  await trial
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill('Return the full output [studio-long-reply]');
  await trial.getByRole('button', { name: 'Send', exact: true }).click();
  const log = trial.getByRole('log');
  await expect(log.getByRole('heading', { name: 'Full reply received' })).toBeVisible();
  await expect(trial.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
  const visibleWords = await log.evaluate(
    (element) => element.textContent?.match(/\bx\b/g)?.length,
  );
  expect(visibleWords).toBe(130_000);
  await expect(trial.getByRole('alert')).toHaveCount(0);
});
