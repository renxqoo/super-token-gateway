import type { AuthResult } from './auth-contract';
import { hasControlCharacters, isRecord } from '../../lib/validation';

export function readRegistrationEmail(input: unknown) {
  if (typeof input !== 'string' || hasControlCharacters(input)) return null;
  const email = input.trim().replace(/[A-Z]/g, (letter) => letter.toLowerCase());
  return Array.from(email).length <= 50 &&
    /^(?:[^\s"@]+|"[^"@]*")@[^\s@.]+(?:\.[^\s@.]+)+\.?$/u.test(email)
    ? email
    : null;
}

export function readRegistrationCode(input: unknown) {
  if (typeof input !== 'string') return null;
  const code = input.trim().toLowerCase();
  return /^[0-9a-f]{6}$/.test(code) ? code : null;
}

export function registrationEmailIdentity(email: string) {
  return Array.from(email, (character) => (character === 'İ' ? 'i' : character.toLowerCase())).join(
    '',
  );
}

export function readEmailVerification(input: unknown): AuthResult<{ email: string; code: string }> {
  const email = isRecord(input) ? readRegistrationEmail(input.email) : null;
  if (!email) return { ok: false, error: { kind: 'validation', field: 'email' } };
  const code = isRecord(input) ? readRegistrationCode(input.code) : null;
  return code
    ? { ok: true, data: { email, code } }
    : { ok: false, error: { kind: 'validation', field: 'verificationCode' } };
}
