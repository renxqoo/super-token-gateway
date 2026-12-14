import { expect, test } from 'vitest';
import {
  formatMicroCredits,
  formatMicroCreditsPlain,
  formatMicroUsd,
  formatQuoteUsd,
  isDecimalInteger,
  parseCreditInput,
} from '../credits';

test.each([
  ['1', '0.0001'],
  ['-1', '-0.0001'],
  ['0', '0.0000'],
  ['9007199254740993', '900,719,925,474.0993'],
  ['9223372036854775807', '922,337,203,685,477.5807'],
])('micro amount %s retains every fractional digit', (micro, expected) => {
  expect(formatMicroCredits(micro, 'en')).toBe(expected);
});
test('credit amounts use the selected locale for decimal separator and digits', () => {
  expect(formatMicroCredits('12345', 'de')).toBe('1,2345');
  expect(formatMicroCredits('1', 'ar-u-nu-arab')).toBe('\u0660\u066b\u0660\u0660\u0660\u0661');
});
test.each([
  ['0.0001', '1'],
  ['12.3456', '123456'],
  ['100000000000', '1000000000000000'],
  ['100000000000.0001', '1000000000000001'],
  ['900719925474.0991', '9007199254740991'],
])('credit input %s converts exactly to integer micro', (value, expected) =>
  expect(parseCreditInput(value)).toBe(expected),
);
test.each(['', '-1', '0', '01', '0.00001', '1e3', '900719925474.0992', '1,23', 'Infinity'])(
  'invalid credit input %s is rejected',
  (value) => expect(parseCreditInput(value)).toBeNull(),
);
test.each(['01', '1.1', '1e5', '', 'a', '1'.repeat(101)])(
  'invalid decimal amount %s cannot reach formatting',
  (value) => {
    expect(isDecimalInteger(value)).toBe(false);
    expect(() => formatMicroCredits(value, 'en')).toThrow();
  },
);

test.each([
  ['0', 'en', '0'],
  ['150000', 'en', '15'],
  ['32500', 'en', '3.25'],
  ['1', 'en', '0.0001'],
  ['-12500', 'de', '-1,25'],
  ['9007199254740993', 'en', '900,719,925,474.0993'],
  ['12500', 'ar-u-nu-arab', '١٫٢٥'],
  ['10000', 'ar-u-nu-arab', '١'],
])(
  'concise credits preserve exact value and localized digits for %s in %s',
  (micro, locale, expected) => {
    expect(formatMicroCredits(micro, locale, { trimTrailingZeros: true })).toBe(expected);
  },
);

test.each([
  ['1234567', 'en', '123.45'],
  ['-12999', 'de', '-1,29'],
  ['9007199254740993', 'en', '900,719,925,474.09'],
  ['1', 'ar-u-nu-arab', '٠٫٠٠'],
])(
  'wallet credit display %s in %s keeps two decimals without floating point',
  (micro, locale, expected) => {
    expect(formatMicroCredits(micro, locale, { fractionDigits: 2 })).toBe(expected);
  },
);

test.each([
  ['0', '0.0000'],
  ['49', '0.0049'],
  ['-123456', '-12.3456'],
  ['9007199254740993', '900719925474.0993'],
])(
  'plain reconciliation credits %s keeps exact four decimals without grouping',
  (micro, expected) => {
    expect(formatMicroCreditsPlain(micro)).toBe(expected);
  },
);

test('plain reconciliation credits rejects invalid input', () => {
  expect(() => formatMicroCreditsPlain('1.5')).toThrow();
});

test.each([
  ['0', 'en', '$0.0000'],
  ['1000000', 'en', '$1.0000'],
  ['1234500', 'en', '$1.2345'],
  ['-500000', 'de', '-$0,5000'],
  ['100', 'en', '$0.0001'],
])('micro USD formatting converts %s accurately in %s', (micro, locale, expected) => {
  expect(formatMicroUsd(micro, locale)).toBe(expected);
});

test('micro USD formatting rejects invalid input', () => {
  expect(() => formatMicroUsd('abc', 'en')).toThrow();
});

test.each([
  ['0', 'en', '$0.00'],
  ['10', 'en', '$0.10'],
  ['31.5', 'en', '$0.315'],
  ['0.000001', 'en', '$0.00000001'],
  ['9007199254740993.01', 'en', '$90,071,992,547,409.9301'],
  ['31.5', 'de-DE', '$0,315'],
])('quoted %s credits display the exact USD equivalent in %s', (credits, locale, expected) => {
  expect(formatQuoteUsd(credits, locale)).toBe(expected);
});
