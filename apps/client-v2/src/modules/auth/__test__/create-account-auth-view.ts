import { vi } from 'vitest';
import type { AuthView } from '../session';

export function createAccountAuthView(): AuthView {
  return {
    isLogin: true,
    status: 'authenticated',
    user: { id: '42', username: 'alice', displayName: 'Alice' },
    error: null,
    revision: 0,
    registeredUsername: '',
    sessionOrigin: 'initial',
    restore: vi.fn().mockResolvedValue({ ok: true, data: null }),
    login: vi.fn().mockResolvedValue({ ok: false, error: { kind: 'network' } }),
    logout: vi.fn().mockResolvedValue({ ok: true, data: null }),
    rememberRegistration: vi.fn(),
  };
}
