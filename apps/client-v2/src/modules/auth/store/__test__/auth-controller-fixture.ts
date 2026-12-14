import { vi } from 'vitest';
import type { AuthActionsPort } from '../../auth-contract';
import type { AuthSession, AuthSnapshot } from '../../auth-contract';
import { createAuthController } from '../create-auth-controller';
import { createAuthStore } from '../create-auth-store';
import type { requestAuthLock } from '../request-auth-lock';

export const session: AuthSession = {
  user: { id: '42', username: 'alice', displayName: 'Alice' },
  accessExpiresAt: Date.now() + 900000,
  sessionExpiresAt: Date.now() + 86400000,
};

const lock: typeof requestAuthLock = async (task, signal) => {
  if (signal.aborted) return { ok: false, error: { kind: 'aborted' } };
  try {
    return await task();
  } catch {
    return { ok: false, error: { kind: 'network' } };
  }
};

export function controllerFixture(initial: AuthSnapshot = { status: 'anonymous' }) {
  const actions: AuthActionsPort = {
    restore: vi.fn<AuthActionsPort['restore']>().mockResolvedValue({ ok: true, data: session }),
    login: vi.fn<AuthActionsPort['login']>().mockResolvedValue({ ok: true, data: session }),
    logout: vi.fn<AuthActionsPort['logout']>().mockResolvedValue({ ok: true, data: null }),
  };
  const store = createAuthStore(initial);
  const controller = createAuthController({ store, actions, lock });
  return { store, actions, controller };
}
