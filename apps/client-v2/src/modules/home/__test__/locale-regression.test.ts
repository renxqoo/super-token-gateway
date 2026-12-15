import { expect, test } from 'vitest';
import { parsePublishedHome } from '../server';
import sample from '../testing/home.generated';

test('homepage content rejects a different locale rather than publishing the wrong translation', () => {
  expect(() => parsePublishedHome(sample, { locale: 'zh' })).toThrow();
});
