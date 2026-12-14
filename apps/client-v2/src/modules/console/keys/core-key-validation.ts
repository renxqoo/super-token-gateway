import type {
  CoreKeyStatus,
  CreateKeyInput,
  KeyModelModality,
  KeysQuery,
  UpdateKeyInput,
} from './core-keys-contract';

export function isKeyRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isKeyModels(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((model) => isKeyLabel(model, 200));
}

export function isKeyLabel(value: unknown, maxBytes: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value === value.trim() &&
    !value.includes(String.fromCharCode(0)) &&
    !value.includes('\r') &&
    !value.includes('\n') &&
    !Array.from(value).some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    ) &&
    new TextEncoder().encode(value).length <= maxBytes
  );
}

export function isKeyInteger(value: unknown, positive = false): value is string {
  return (
    typeof value === 'string' &&
    /^(0|[1-9]\d{0,18})$/.test(value) &&
    BigInt(value) <= 9223372036854775807n &&
    (!positive || BigInt(value) > 0n)
  );
}

const keyUuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isKeyID(value: unknown): value is string {
  if (typeof value === 'string' && keyUuidPattern.test(value)) return true;
  return isKeyInteger(value, true) && BigInt(value) <= 9007199254740991n;
}

export function isKeyDate(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

export function isKeyStatus(value: unknown): value is CoreKeyStatus {
  return (
    value === 'active' ||
    value === 'disabled' ||
    value === 'expired' ||
    value === 'revoked' ||
    value === 'exhausted'
  );
}

export function isKeyModelModality(value: unknown): value is KeyModelModality {
  return (
    value === 'text' ||
    value === 'image' ||
    value === 'video' ||
    value === 'audio' ||
    value === 'embedding'
  );
}

function validOptionalBudget(value: unknown) {
  return (
    value === undefined ||
    value === null ||
    value === '' ||
    (isKeyInteger(value, true) && BigInt(value) <= 9007199254740991n)
  );
}

function validFutureExpiry(value: unknown, now: number) {
  return (
    value === undefined ||
    value === null ||
    (isKeyDate(value) &&
      Date.parse(value) > now &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value))
  );
}

export function validCreateKey(input: unknown, now = Date.now()): input is CreateKeyInput {
  if (!isKeyRecord(input)) return false;
  return (
    isKeyLabel(input.name, 50) &&
    validOptionalBudget(input.budgetMicro) &&
    validModelScope(input.models ?? []) &&
    validFutureExpiry(input.expiresAt, now)
  );
}

export function validUpdateKey(input: unknown, now = Date.now()): input is UpdateKeyInput {
  if (!isKeyRecord(input)) return false;
  const keys = Object.keys(input).filter((key) => input[key] !== undefined);
  if (keys.length === 0) return false;
  if (keys.some((key) => !['name', 'budgetMicro', 'models', 'expiresAt'].includes(key)))
    return false;
  if (input.name !== undefined && !isKeyLabel(input.name, 50)) return false;
  if (input.budgetMicro !== undefined && !validOptionalBudget(input.budgetMicro)) return false;
  if (input.models !== undefined && !validModelScope(input.models)) return false;
  if (input.expiresAt !== undefined && !validFutureExpiry(input.expiresAt, now)) return false;
  return true;
}

function validModelScope(value: unknown): value is string[] {
  return (
    isKeyModels(value) &&
    value.length <= 50 &&
    new Set(value).size === value.length &&
    value.every(
      (model) =>
        !model.includes(',') &&
        !Array.from(model).some(
          (character) => character.charCodeAt(0) <= 32 || character.charCodeAt(0) === 127,
        ),
    )
  );
}

function optionalKeyword(value: unknown) {
  return (
    value === undefined ||
    (typeof value === 'string' &&
      new TextEncoder().encode(value).length <= 200 &&
      !Array.from(value).some(
        (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
      ))
  );
}

function optionalLabel(value: unknown, maxBytes: number) {
  return value === undefined || value === '' || isKeyLabel(value, maxBytes);
}

function optionalPage(value: unknown, maximum: number) {
  return (
    value === undefined ||
    (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= maximum)
  );
}

export function validKeysQuery(input: unknown): input is KeysQuery {
  if (!isKeyRecord(input)) return false;
  return (
    optionalPage(input.page, 1000000) &&
    optionalPage(input.size, 100) &&
    optionalKeyword(input.search) &&
    optionalLabel(input.model, 200) &&
    (input.status === undefined || input.status === 'all' || isKeyStatus(input.status))
  );
}
