import { vi } from 'vitest';
import type { AuthSiteStatus, AuthSnapshot, AuthView } from '../..';

export const siteStatus: AuthSiteStatus = {
  registerEnabled: true,
  passwordRegisterEnabled: true,
  emailVerificationRequired: false,
  passwordLoginEnabled: true,
};

export function createScreenAuthView(snapshot: AuthSnapshot = { status: 'anonymous' }): AuthView {
  return {
    isLogin: snapshot.status === 'authenticated',
    status: snapshot.status,
    user: snapshot.status === 'authenticated' ? snapshot.session.user : null,
    error: snapshot.status === 'unavailable' ? snapshot.error : null,
    revision: 0,
    registeredUsername: '',
    sessionOrigin: 'initial',
    restore: vi.fn().mockResolvedValue({ ok: true, data: null }),
    login: vi.fn().mockResolvedValue({
      ok: true,
      data: {
        user: { id: '42', username: 'alice', displayName: 'Alice' },
        accessExpiresAt: 100000,
        sessionExpiresAt: 200000,
      },
    }),
    logout: vi.fn().mockResolvedValue({ ok: true, data: null }),
    rememberRegistration: vi.fn(),
  };
}
