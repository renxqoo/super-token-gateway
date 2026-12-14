import { expect, test } from 'vitest';
import { validPreviewGrant } from '../preview-contract';

test('opaque grants are treated as bounded credentials without decoding client-controlled claims', () => {
  expect(validPreviewGrant('random-opaque-credential-'.padEnd(43, 'g'))).toBe(true);
  expect(validPreviewGrant('a'.repeat(1024))).toBe(true);
});

test.each([
  null,
  undefined,
  1,
  true,
  '',
  'short',
  'a'.repeat(1025),
  `${'a'.repeat(43)}\r\nX-Header: private`,
  'a b'.repeat(30),
])('malformed opaque credential %j cannot become an Authorization value', (value) => {
  expect(validPreviewGrant(value)).toBe(false);
});
