import { expect, test } from 'vitest';
import { readSystemErrorRetryPath } from '../system-error-recovery';

test('recovery retains a localized address and query while discarding the transient Flight parameter', () => {
  expect(
    readSystemErrorRetryPath('/zh-TW/models/image-model?catalog=%2Fmodels&_rsc=temporary#studio'),
  ).toBe('/zh-TW/models/image-model?catalog=%2Fmodels#studio');
});

test.each(['en-u-ca-buddhist', 'en-x-a', 'abcde'])(
  'regression: the published language %s retains its recovery address',
  (locale) => {
    expect(readSystemErrorRetryPath(`/${locale}/models?search=image`)).toBe(
      `/${locale}/models?search=image`,
    );
  },
);

test.each([
  null,
  undefined,
  '',
  'https://other.test/en',
  '//other.test/en',
  '/\\other.test/en',
  '/en\n',
  '/site-error?status=503',
  '/404',
  '/en/../site-error',
  `/en/${'a'.repeat(2048)}`,
])('unsafe or recursive recovery address %s is unavailable', (value) =>
  expect(readSystemErrorRetryPath(value)).toBeNull(),
);
