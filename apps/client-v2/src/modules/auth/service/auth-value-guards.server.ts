import 'server-only';
import { isRecord, hasControlCharacters } from '../../../lib/validation';
import { isValidAuthUsername } from '../auth-credential-validation';
import type { AuthUser } from '../auth-contract';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function readNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

function readDisplayName(value: unknown, fallback: string): string {
  const name = readNonEmptyString(value);
  return name && !hasControlCharacters(name) ? name : fallback;
}

export function readAuthUser(value: unknown): AuthUser | null {
  if (isRecord(value) && typeof value.id === 'number' && Number.isSafeInteger(value.id)) {
    value = { ...value, id: String(value.id) };
  }
  if (!isRecord(value) || !isAuthUserId(value.id)) return null;
  const rawUsername = readNonEmptyString(value.username) ?? readNonEmptyString(value.email);
  if (!rawUsername || !isValidAuthUsername(rawUsername)) return null;
  const email =
    typeof value.email === 'string' && !hasControlCharacters(value.email) ? value.email : undefined;
  return {
    id: value.id,
    username: rawUsername,
    displayName: readDisplayName(value.display_name, rawUsername),
    ...(email ? { email } : {}),
  };
}

export function isAuthUserId(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (uuidPattern.test(value)) return true;
  return /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= 922372036854775807n;
}
