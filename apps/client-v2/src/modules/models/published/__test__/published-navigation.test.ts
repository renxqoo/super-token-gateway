import { expect, test } from 'vitest';
import { safePublishedCatalogHref } from '../published-catalog-navigation';
test.each([
  null,
  undefined,
  '/console',
  '//attacker.example/models',
  'https://attacker.example/models',
  'http://[',
  `/models?search=${'x'.repeat(4097)}`,
])('unsafe catalog target %j cannot become an external or unrelated navigation', (value) => {
  expect(safePublishedCatalogHref(value)).toBe('/models');
});
test('complete same-origin catalog query and fragment are preserved without interpreting the search as code', () => {
  expect(
    safePublishedCatalogHref(
      '/models?search=%3Cscript%3E&ids=00000000-0000-4000-8000-000000000001%00000000-0000-4000-8000-000000000002C00000000-0000-4000-8000-000000000010&page=2#results',
    ),
  ).toBe(
    '/models?search=%3Cscript%3E&ids=00000000-0000-4000-8000-000000000001%00000000-0000-4000-8000-000000000002C00000000-0000-4000-8000-000000000010&page=2#results',
  );
});
