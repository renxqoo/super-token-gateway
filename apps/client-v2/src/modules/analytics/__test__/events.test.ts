import { expect, test, vi } from 'vitest';
import { createAnalytics, publicPage } from '../events';
import { googleTagId } from '../../../lib/config/google-tag';

test('events are dropped before consent and after withdrawal, and an adapter failure does not block a second provider', () => {
  const send = vi.fn();
  let allowed = false;
  const analytics = createAnalytics(
    [
      {
        send() {
          throw new Error('offline');
        },
      },
      { send },
    ],
    () => allowed,
  );
  analytics.track('oneaster_page_view', { page: 'home' });
  allowed = true;
  const payload = { page: 'pricing' as const, query: 'private' };
  analytics.track('oneaster_page_view', payload);
  allowed = false;
  analytics.track('oneaster_page_view', { page: 'model' });
  expect(send.mock.calls).toEqual([[{ event: 'oneaster_page_view', page: 'pricing' }]]);
});

test.each([
  '/console/keys',
  '/console/billing',
  '/github-return',
  '/login',
  '/register',
  '/studio',
  '/create',
  '/unknown',
])('tracking is disabled on %s', (path) => {
  expect(publicPage('/models/example')).toBe('model');
  expect(publicPage(path)).toBeNull();
});

test('the production container defaults to the official origin and honors the deployment switch', () => {
  const production = {
    NODE_ENV: 'production' as const,
    ONEASTER_APP_ORIGIN: 'https://oneaster.ai',
  };
  expect(googleTagId(production)).toBe('GTM-PKK8ZT9N');
  expect(googleTagId({ ...production, ONEASTER_GTM_ID: '' })).toBeNull();
  expect(googleTagId({ ...production, ONEASTER_GTM_ID: 'GTM-ABC&debug=1' })).toBeNull();
  expect(
    googleTagId({ ...production, ONEASTER_APP_ORIGIN: 'https://preview.oneaster.ai' }),
  ).toBeNull();
  expect(
    googleTagId({ ...production, NODE_ENV: 'development', ONEASTER_GTM_ID: 'GTM-PKK8ZT9N' }),
  ).toBeNull();
});
