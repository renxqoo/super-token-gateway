import { expect, test } from 'vitest';
import {
  hasControlCharacters,
  isControlFreeString,
  isDigits,
  isEmail,
  isObject,
  isOwnKey,
  isRecord,
  isSafeIntegerInRange,
  isStringLengthInRange,
  isUuid,
  isValidMoneyGrouping,
} from '../validation';

test.each([
  [null, false, false],
  [undefined, false, false],
  ['text', false, false],
  [1, false, false],
  [false, false, false],
  [{}, true, true],
  [{ name: 'aster' }, true, true],
  [[], true, false],
])('object and record guards distinguish arrays for %j', (value, object, record) => {
  expect(isObject(value)).toBe(object);
  expect(isRecord(value)).toBe(record);
});

test.each([
  ['accepted', true],
  ['missing', false],
  ['constructor', false],
  ['__proto__', false],
  ['toString', false],
  [null, false],
  [1, false],
  [Symbol('accepted'), false],
])('own key guard excludes inherited and non-string keys for %s', (value, expected) => {
  expect(isOwnKey({ accepted: undefined }, value)).toBe(expected);
});

test.each([
  ['', { minimum: 1, maximum: 20 }, false],
  ['alex', { minimum: 1, maximum: 20 }, true],
  ['星星', { minimum: 1, maximum: 20 }, true],
  ['a'.repeat(20), { minimum: 1, maximum: 20 }, true],
  ['a'.repeat(21), { minimum: 1, maximum: 20 }, false],
  [null, { minimum: 1, maximum: 20 }, false],
  ['🌟'.repeat(20), { minimum: 1, maximum: 20 }, true],
  ['🌟'.repeat(21), { minimum: 1, maximum: 20 }, false],
  ['', { minimum: 8, maximum: 128 }, false],
  ['       ', { minimum: 8, maximum: 128 }, false],
  ['        ', { minimum: 8, maximum: 128 }, true],
  ['seven77', { minimum: 8, maximum: 128 }, false],
  ['password', { minimum: 8, maximum: 128 }, true],
  ['a'.repeat(128), { minimum: 8, maximum: 128 }, true],
  ['a'.repeat(129), { minimum: 8, maximum: 128 }, false],
  [undefined, { minimum: 8, maximum: 128 }, false],
  ['🌟'.repeat(7), { minimum: 8, maximum: 128 }, false],
  ['🌟'.repeat(8), { minimum: 8, maximum: 128 }, true],
  ['🌟'.repeat(128), { minimum: 8, maximum: 128 }, true],
  ['🌟'.repeat(129), { minimum: 8, maximum: 128 }, false],
  ['', { minimum: 1, maximum: 128 }, false],
  [' ', { minimum: 1, maximum: 128 }, true],
  ['short', { minimum: 1, maximum: 128 }, true],
  ['a'.repeat(128), { minimum: 1, maximum: 128 }, true],
  ['a'.repeat(129), { minimum: 1, maximum: 128 }, false],
])('string %j respects inclusive code point bounds %j', (value, bounds, expected) => {
  expect(isStringLengthInRange(value, bounds)).toBe(expected);
});

test('length validation preserves raw whitespace and supports UTF-16 limits explicitly', () => {
  expect(isStringLengthInRange('  a  ', { minimum: 1, maximum: 1 })).toBe(false);
  expect(
    isStringLengthInRange('🌟'.repeat(20), { minimum: 1, maximum: 40, unit: 'codeUnit' }),
  ).toBe(true);
  expect(
    isStringLengthInRange('🌟'.repeat(21), { minimum: 1, maximum: 40, unit: 'codeUnit' }),
  ).toBe(false);
  expect(isStringLengthInRange('', { minimum: 0, maximum: 0 })).toBe(true);
});

test.each([
  ['', false],
  ['hello', false],
  ['hello@example', false],
  ['hello @example.com', false],
  ['hello@example.com', true],
  [`${'a'.repeat(38)}@example.com`, true],
  [`${'a'.repeat(39)}@example.com`, false],
  [`${'🌟'.repeat(44)}@b.com`, true],
  [`${'🌟'.repeat(45)}@b.com`, false],
  [' a@example.com', false],
  ['a@example.com\n', false],
  ['a@@example.com', false],
  [123, false],
])('email %j respects format and the caller-provided length limit', (value, expected) => {
  expect(isEmail(value, 50)).toBe(expected);
});

test.each([
  ['', false],
  ['12345', false],
  ['123456', true],
  ['012345', true],
  ['1234567', false],
  ['12a456', false],
  ['１２３４５６', false],
  ['١٢٣٤٥٦', false],
  ['123456\n', false],
  [123456, false],
])(
  'fixed length digit strings reject non-ASCII digits and extra characters: %j',
  (value, expected) => {
    expect(isDigits(value, 6)).toBe(expected);
  },
);

test('digit strings can be checked without an exact length', () => {
  expect(isDigits('0')).toBe(true);
  expect(isDigits('0123456789')).toBe(true);
  expect(isDigits('')).toBe(false);
  expect(isDigits('1.2')).toBe(false);
});

test.each([
  ['aster', false],
  [' aster ', false],
  ['星🌟', false],
  ['\u0000', true],
  ['a\t', true],
  ['\naster\n', true],
  ['\u001f', true],
  ['\u007f', true],
])(
  'control character detection handles %j without treating spaces as controls',
  (value, expected) => {
    expect(hasControlCharacters(value)).toBe(expected);
  },
);

test.each([
  ['', false],
  [' ', true],
  ['🌟'.repeat(20), true],
  ['🌟'.repeat(21), false],
  ['a\u0000', false],
  ['a\u007f', false],
  [null, false],
])('bounded control-free strings retain Unicode and reject %j when invalid', (value, expected) => {
  expect(isControlFreeString(value, 20)).toBe(expected);
});

test.each([
  ['12345678-1234-1234-1234-123456789abc', true],
  ['ABCDEF12-ABCD-ABCD-ABCD-ABCDEF123456', true],
  ['00000000-0000-0000-0000-000000000000', true],
  ['12345678123412341234123456789abc', false],
  ['12345678-1234-1234-1234-123456789abz', false],
  ['12345678-1234-1234-1234-123456789abc\n', false],
  ['', false],
  [null, false],
])('UUID validation checks hex shape without imposing a version: %j', (value, expected) => {
  expect(isUuid(value)).toBe(expected);
});

test.each([
  [100, true],
  [1000000, true],
  [99, false],
  [1000001, false],
  [100.1, false],
  [NaN, false],
  [Infinity, false],
  [-Infinity, false],
  ['100', false],
  [null, false],
])(
  'safe integer ranges include both bounds and reject invalid numeric inputs: %j',
  (value, expected) => {
    expect(isSafeIntegerInRange(value, 100, 1000000)).toBe(expected);
  },
);

test('integer ranges reject precision loss even when it falls within the numeric bounds', () => {
  expect(isSafeIntegerInRange(Number.MAX_SAFE_INTEGER, 1, Number.MAX_VALUE)).toBe(true);
  expect(isSafeIntegerInRange(Number.MAX_SAFE_INTEGER + 1, 1, Number.MAX_VALUE)).toBe(false);
});

test.each([
  [['0012'], { primary: 3, secondary: 3 }, true],
  [['1', '234', '567'], { primary: 3, secondary: 3 }, true],
  [['12', '34', '567'], { primary: 3, secondary: 2 }, true],
  [['1', '234', '567'], { primary: 3, secondary: 2 }, false],
  [['1234', '567'], { primary: 3, secondary: 3 }, false],
  [['00', '123'], { primary: 3, secondary: 3 }, false],
  [['1', '23'], { primary: 3, secondary: 3 }, false],
  [['1', ''], { primary: 3, secondary: 3 }, false],
  [['a'], { primary: 3, secondary: 3 }, false],
  [[], { primary: 3, secondary: 3 }, false],
])('money grouping %j follows the supplied group sizes %j', (groups, sizes, expected) => {
  expect(isValidMoneyGrouping(groups, sizes)).toBe(expected);
});
