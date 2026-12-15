export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return isObject(value) && !Array.isArray(value);
}

export function isOwnKey<T extends object>(object: T, value: unknown): value is keyof T {
  return typeof value === 'string' && Object.hasOwn(object, value);
}

export function isStringLengthInRange(
  value: unknown,
  {
    minimum,
    maximum,
    unit = 'codePoint',
  }: { minimum: number; maximum: number; unit?: 'codePoint' | 'codeUnit' },
): value is string {
  if (typeof value !== 'string') return false;
  const length = unit === 'codePoint' ? Array.from(value).length : value.length;
  return length >= minimum && length <= maximum;
}

export function hasControlCharacters(value: string) {
  return Array.from(value).some(
    (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
  );
}

export function isControlFreeString(value: unknown, maximum: number): value is string {
  return isStringLengthInRange(value, { minimum: 1, maximum }) && !hasControlCharacters(value);
}

export function isEmail(value: unknown, maximum: number): value is string {
  return (
    isStringLengthInRange(value, { minimum: 1, maximum }) &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
  );
}

export function isDigits(value: unknown, length?: number): value is string {
  return (
    typeof value === 'string' &&
    /^\d+$/.test(value) &&
    (length === undefined || value.length === length)
  );
}

export function isValidMoneyGrouping(
  groups: string[],
  sizes: { primary: number; secondary: number },
) {
  if (groups.some((section) => !isDigits(section))) return false;
  if (groups.length === 1) return true;
  const first = groups[0] ?? '';
  return (
    !first.startsWith('0') &&
    first.length <= sizes.secondary &&
    groups.at(-1)?.length === sizes.primary &&
    groups.slice(1, -1).every((section) => section.length === sizes.secondary)
  );
}

export function isUuid(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(value)
  );
}

export function isAccountId(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (isUuid(value)) return true;
  return /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n;
}

export function isSafeIntegerInRange(
  value: unknown,
  minimum: number,
  maximum: number,
): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum && value <= maximum
  );
}
