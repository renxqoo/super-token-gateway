import { expect, test } from 'vitest';
import { assertContentOrigin, parseContentOrigin } from '../content-origin';

test('a production build cannot switch between local and CMS publications at startup', () => {
  expect(() => assertContentOrigin(null, 'https://cms.oneaster.test')).toThrow();
  expect(() =>
    assertContentOrigin('https://cms.oneaster.test', 'https://other.oneaster.test'),
  ).toThrow();
  expect(() =>
    assertContentOrigin('https://cms.oneaster.test', 'https://cms.oneaster.test/'),
  ).not.toThrow();
  expect(() => assertContentOrigin('https://cms.oneaster.test')).not.toThrow();
  expect(parseContentOrigin('http://[::1]:4192')).toBe('http://[::1]:4192');
});
