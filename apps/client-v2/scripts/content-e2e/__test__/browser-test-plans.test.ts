import { expect, it } from 'vitest';
import { browserTestPlans } from '../browser-test-plans';

it('publishing fault specs run separately from ordinary journeys without losing selection filters', () => {
  expect(
    browserTestPlans([
      'e2e/announcements.spec.ts',
      'e2e/home.spec.ts',
      'e2e/content-feedback.spec.ts',
      'e2e/image-reference.spec.ts',
      'e2e/agreements.spec.ts',
      'e2e/footer-models.spec.ts',
      '--workers=2',
    ]),
  ).toEqual([
    [
      'e2e/home.spec.ts',
      'e2e/image-reference.spec.ts',
      'e2e/footer-models.spec.ts',
      '--workers=2',
      '--no-deps',
    ],
    [
      'e2e/announcements.spec.ts',
      'e2e/content-feedback.spec.ts',
      'e2e/agreements.spec.ts',
      '--workers=2',
      '--no-deps',
    ],
  ]);
});

it('native and content feedback faults remain in one bounded publication plan', () => {
  expect(browserTestPlans(['e2e/native-content.spec.ts', 'e2e/content-feedback.spec.ts'])).toEqual([
    ['e2e/native-content.spec.ts', 'e2e/content-feedback.spec.ts', '--no-deps'],
  ]);
});
it('verification journeys run with their own server configuration and preserve selection filters', () => {
  expect(
    browserTestPlans(['e2e/auth.spec.ts', 'e2e/auth-turnstile.spec.ts', '--workers=2']),
  ).toEqual([
    ['e2e/auth.spec.ts', '--workers=2', '--no-deps'],
    ['e2e/auth-turnstile.spec.ts', '--workers=2', '--config=playwright.turnstile.config.ts'],
  ]);
  expect(browserTestPlans(['e2e/auth-turnstile.spec.ts'])).toEqual([
    ['e2e/auth-turnstile.spec.ts', '--config=playwright.turnstile.config.ts'],
  ]);
  expect(browserTestPlans([])).toEqual([[], ['--config=playwright.turnstile.config.ts']]);
});
