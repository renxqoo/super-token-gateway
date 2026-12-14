import { expect, test } from 'vitest';
import { parseMoneyCents, parseMoneyCentsBigInt } from '../parse-money-cents';

test('very large localized money remains exact for limit feedback without becoming a payable number', () => {
  expect(parseMoneyCentsBigInt('3123123123123123', 'zh')).toBe(312312312312312300n);
  expect(parseMoneyCentsBigInt('٣٬١٢٣٬١٢٣٬١٢٣٬١٢٣٬١٢٣', 'ar')).toBe(312312312312312300n);
  expect(parseMoneyCents('3123123123123123', 'zh')).toBeNull();
});

test.each([
  ['en', '12.34', 1234],
  ['en', '1,234.56', 123456],
  ['en', '5.29', 529],
  ['en', '0012.30', 1230],
  ['de', '12,34', 1234],
  ['de', '1.234,56', 123456],
  ['fr', '1 234,56', 123456],
  ['fr', '1 234,56', 123456],
  ['fr', '1 234,56', 123456],
  ['ru', '1 234,56', 123456],
  ['es', '1.234,56', 123456],
  ['ar', '١٬٢٣٤٫٥٦', 123456],
  ['ar', '١٢٫٣٤', 1234],
  ['ar', '12', 1200],
  ['hi-IN', '12,34,567.89', 123456789],
  ['en', '90071992547409.91', 9007199254740991],
])(
  'localized amount %s %s preserves cents instead of rejecting local numbers',
  (locale, amount, expected) => {
    expect(parseMoneyCents(amount, locale)).toBe(expected);
  },
);

test.each([
  ['en', ''],
  ['en', '1.001'],
  ['en', '12,34'],
  ['en', '1234,567.89'],
  ['en', '1,,234'],
  ['en', '1,234,56'],
  ['en', '00,123.45'],
  ['en', ',123.45'],
  ['en', '1,234.5,6'],
  ['en', '12.'],
  ['en', '.12'],
  ['en', '+12'],
  ['en', '-12'],
  ['en', '1e3'],
  ['en', 'Infinity'],
  ['en', '12 USD'],
  ['en', '١٢.٣٤'],
  ['en', '1 234.56'],
  ['en', '90071992547409.92'],
  ['en', '9'.repeat(65)],
  ['de', '12.34'],
  ['de', '1,234.56'],
  ['de', '12,34,56'],
  ['fr', '1.234,56'],
  ['fr', '1 23,45'],
  ['fr', '1\t234,56'],
  ['ar', '١٢,٣٤'],
  ['hi-IN', '1,234,567.89'],
])('malformed or foreign amount %s %s cannot be silently reinterpreted', (locale, amount) => {
  expect(parseMoneyCents(amount, locale)).toBeNull();
});
