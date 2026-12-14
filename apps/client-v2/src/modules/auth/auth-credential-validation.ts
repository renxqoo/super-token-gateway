import { hasControlCharacters } from '../../lib/validation';

export function isValidAuthUsername(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    Array.from(value).length <= 254 &&
    !hasControlCharacters(value)
  );
}

export function isValidAuthPassword(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const { length } = Array.from(value);
  return length >= 1 && length <= 128;
}

export function isValidRegistrationUsername(value: unknown): value is string {
  return isValidAuthUsername(value) && value === value.trim();
}

export function isValidRegistrationPassword(value: unknown): value is string {
  return isValidAuthPassword(value) && Array.from(value).length >= 8;
}
