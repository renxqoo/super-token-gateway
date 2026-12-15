import { z } from 'zod';
import type { AuthSiteStatus } from './auth-contract';

const schema = z.strictObject({
  registerEnabled: z.boolean(),
  passwordRegisterEnabled: z.boolean(),
  emailVerificationRequired: z.boolean(),
  passwordLoginEnabled: z.boolean(),
  githubLoginEnabled: z.boolean().optional(),
  turnstile: z.strictObject({ siteKey: z.string().regex(/^[\x21-\x7e]{1,2048}$/) }).optional(),
});

export function parseAuthSiteStatus(value: unknown): AuthSiteStatus {
  return schema.parse(value);
}
