import 'server-only';
import type { AuthCookieJar, AuthService } from './auth-server-types';
import type { AuthError, AuthResult, AuthSnapshot } from '../auth-contract';
import { gitHubLoginPage } from '../github-login-contract';

function unavailableGitHubStart(_jar: AuthCookieJar, locale: unknown, next: unknown) {
  return Promise.resolve(gitHubLoginPage(locale, next, 'failed'));
}
function unavailableGitHubCallback() {
  return Promise.resolve(gitHubLoginPage(null, null, 'failed'));
}
function unavailableGitHubChallenge() {
  return Promise.resolve([]);
}
function unavailableGitHubProof() {
  return Promise.resolve(false);
}

export function createUnavailableAuthService(error: AuthError, cookieName: string): AuthService {
  function fail(): Promise<AuthResult<never>> {
    return Promise.resolve({ ok: false, error });
  }
  function getSnapshot(jar: AuthCookieJar): Promise<AuthSnapshot> {
    return Promise.resolve(
      jar.getAll(cookieName).length > 0
        ? { status: 'unavailable', error }
        : { status: 'anonymous' },
    );
  }
  return {
    github: {
      start: unavailableGitHubStart,
      stage: unavailableGitHubCallback,
      startAccount: fail,
      unbindAccount: fail,
      beginBindPasskey: fail,
      hasPasswordProof: unavailableGitHubProof,
      setPassword: fail,
      clear: () => {},
      finish: fail,
      readChallenge: unavailableGitHubChallenge,
      beginPasskey: fail,
      verify: fail,
    },
    authenticate: fail,
    getStatus: fail,
    login: fail,
    register: fail,
    sendRegistrationCode: fail,
    restore: fail,
    logout: fail,
    getSnapshot,
    getAccountProfile: fail,
    updateProfile: fail,
    listSessions: fail,
    revokeSession: fail,
    requestPasswordReset: fail,
    confirmPasswordReset: fail,
    previewUserInvitation: fail,
    acceptUserInvitation: fail,
    beginPasswordPasskey: fail,
    changePassword: fail,
  };
}
