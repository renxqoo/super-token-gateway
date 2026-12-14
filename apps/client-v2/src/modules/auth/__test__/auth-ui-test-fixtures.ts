import { vi } from 'vitest';
import type { AuthResult, AuthSession, AuthSiteStatus } from '../auth-contract';

export const siteStatus: AuthSiteStatus = {
  registerEnabled: true,
  passwordRegisterEnabled: true,
  emailVerificationRequired: false,
  passwordLoginEnabled: true,
};

export function createFormProps() {
  return {
    siteStatus,
    onSubmit: vi
      .fn<() => Promise<AuthResult<AuthSession | null>>>()
      .mockResolvedValue({ ok: true, data: null }),
  };
}
