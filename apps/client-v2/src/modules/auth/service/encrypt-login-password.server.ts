import 'server-only';
import { Buffer } from 'node:buffer';
import { constants, createCipheriv, publicEncrypt, randomBytes } from 'node:crypto';
import { isControlFreeString, isRecord } from '../../../lib/validation';
import type { AuthCredentials, AuthResult } from '../auth-contract';

export function encryptLoginPassword(
  value: unknown,
  input: AuthCredentials,
): AuthResult<Record<string, unknown>> {
  const fields = encryptPasswordFields(value, input.password);
  return fields.ok ? { ok: true, data: { username: input.username, ...fields.data } } : fields;
}

export function encryptPasswordFields(
  value: unknown,
  password: string,
): AuthResult<Record<string, unknown>> {
  if (!isRecord(value) || typeof value.enabled !== 'boolean')
    return { ok: false, error: { kind: 'invalid-response' } };
  if (!value.enabled) return { ok: true, data: { password } };
  if (
    !isControlFreeString(value.kid, 128) ||
    typeof value.public_key !== 'string' ||
    value.public_key.length > 8192
  )
    return { ok: false, error: { kind: 'invalid-response' } };
  try {
    const key = randomBytes(32);
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(Buffer.from(`password-v2:${value.kid}`));
    const ciphertext = Buffer.concat([
      cipher.update(password, 'utf8'),
      cipher.final(),
      cipher.getAuthTag(),
    ]);
    const wrapped = publicEncrypt(
      {
        key: value.public_key,
        padding: constants.RSA_PKCS1_OAEP_PADDING,
        oaepHash: 'sha256',
        oaepLabel: Buffer.from('password-v2'),
      },
      key,
    );
    return {
      ok: true,
      data: {
        encryption_key_id: value.kid,
        password_encrypted: [
          'v2',
          wrapped.toString('base64'),
          nonce.toString('base64'),
          ciphertext.toString('base64'),
        ].join('.'),
      },
    };
  } catch {
    return { ok: false, error: { kind: 'invalid-response' } };
  }
}
