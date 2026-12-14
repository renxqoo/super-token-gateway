import 'server-only';
import { z } from 'zod';
import { isControlFreeString, isRecord } from '../../../lib/validation';
import type { PasswordChangeInput, PasswordVerification } from '../account-profile-contract';
import { isValidAuthPassword, isValidRegistrationPassword } from '../auth-credential-validation';

const passwordPasskeyResponse = z.object({
  id: z.string().min(1),
  rawId: z.string().min(1),
  type: z.literal('public-key'),
  authenticatorAttachment: z.enum(['platform', 'cross-platform']).optional(),
  clientExtensionResults: z.record(z.string(), z.unknown()),
  response: z.object({
    authenticatorData: z.string().min(1),
    clientDataJSON: z.string().min(1),
    signature: z.string().min(1),
    userHandle: z.string().nullable().optional(),
  }),
});

export function readVerification(value: unknown): PasswordVerification | null {
  if (!isRecord(value)) return null;
  if (value.method === 'password') return { method: 'password' };
  if (
    value.method === '2fa' &&
    typeof value.code === 'string' &&
    isControlFreeString(value.code.trim(), 64)
  )
    return { method: '2fa', code: value.code.trim() };
  if (value.method !== 'passkey' || !isControlFreeString(value.flowToken, 512)) return null;
  const credential = passwordPasskeyResponse.safeParse(value.credential);
  if (!credential.success) return null;
  const { userHandle, ...response } = credential.data.response;
  return {
    method: 'passkey',
    flowToken: value.flowToken,
    credential: {
      ...credential.data,
      response: { ...response, userHandle: userHandle ?? undefined },
    },
  };
}

export function validatePasswordChange(input: unknown): PasswordChangeInput | null {
  if (
    !isRecord(input) ||
    !isValidAuthPassword(input.currentPassword) ||
    !isValidRegistrationPassword(input.newPassword) ||
    input.currentPassword === input.newPassword
  )
    return null;
  const verification = readVerification(input.verification);
  return verification
    ? { currentPassword: input.currentPassword, newPassword: input.newPassword, verification }
    : null;
}
