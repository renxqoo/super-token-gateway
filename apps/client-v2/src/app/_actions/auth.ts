'use server';

import { runNextAuthAction } from '../../modules/auth/server';
import type {
  AccountOwner,
  AuthCredentials,
  AuthRegistrationInput,
  OAuthProviderId,
  PasswordChangeInput,
} from '../../modules/auth';

export async function loginAuthAction(input: AuthCredentials) {
  return runNextAuthAction(({ service, jar }) => service.login(input, jar));
}

export async function logoutAuthAction() {
  return runNextAuthAction(({ service, jar }) => service.logout(jar));
}

export async function registerAuthAction(input: AuthRegistrationInput) {
  return runNextAuthAction(({ service }) => service.register(input));
}

export async function beginPasswordPasskeyAction(owner: AccountOwner) {
  return runNextAuthAction(({ service, jar }) => service.beginPasswordPasskey(owner, jar));
}

export async function changePasswordAction(owner: AccountOwner, input: PasswordChangeInput) {
  return runNextAuthAction(({ service, jar }) => service.changePassword(owner, input, jar));
}

export async function startGitHubLoginAction(form: FormData) {
  const locale = form.get('locale');
  const next = form.get('next');
  const rawProvider = form.get('provider');
  const provider: OAuthProviderId = rawProvider === 'google' ? 'google' : 'github';
  return runNextAuthAction(async ({ service, jar }) => ({
    ok: true,
    data: await service.github.start(jar, locale, next, provider),
  }));
}

export async function beginGitHubLoginPasskeyAction() {
  return runNextAuthAction(({ service, jar }) => service.github.beginPasskey(jar));
}

export async function verifyGitHubLoginAction(input: unknown) {
  return runNextAuthAction(({ service, jar }) => service.github.verify(jar, input));
}

export async function finishGitHubLoginAction(receipt: string) {
  return runNextAuthAction(({ service, jar }) => service.github.finish(jar, receipt));
}

export async function startGitHubAccountAction(
  owner: AccountOwner,
  locale: unknown,
  request: unknown,
) {
  return runNextAuthAction(({ service, jar }) =>
    service.github.startAccount(jar, { owner, locale, request }),
  );
}

export async function beginGitHubBindPasskeyAction(owner: AccountOwner) {
  return runNextAuthAction(({ service, jar }) => service.github.beginBindPasskey(jar, owner));
}

export async function setGitHubPasswordAction(owner: AccountOwner, password: unknown) {
  return runNextAuthAction(({ service, jar }) =>
    service.github.setPassword(jar, { owner, password }),
  );
}

export async function startOAuthBindAction(
  owner: AccountOwner,
  locale: unknown,
  provider: OAuthProviderId,
) {
  return runNextAuthAction(({ service, jar }) =>
    service.github.startAccount(jar, { owner, locale, request: { intent: 'bind' }, provider }),
  );
}

export async function unbindOAuthAction(owner: AccountOwner, provider: OAuthProviderId) {
  return runNextAuthAction(({ service, jar }) =>
    service.github.unbindAccount(jar, owner, provider),
  );
}

export async function updateProfileAction(owner: AccountOwner, displayName: string) {
  return runNextAuthAction(({ service, jar }) => service.updateProfile(owner, displayName, jar));
}

export async function revokeSessionAction(owner: AccountOwner, sessionId: string) {
  return runNextAuthAction(({ service, jar }) => service.revokeSession(owner, sessionId, jar));
}

export async function requestPasswordResetAction(email: string, turnstileToken?: string) {
  return runNextAuthAction(({ service }) => service.requestPasswordReset(email, turnstileToken));
}

export async function confirmPasswordResetAction(input: {
  email: string;
  code: string;
  newPassword: string;
}) {
  return runNextAuthAction(({ service }) => service.confirmPasswordReset(input));
}

export async function previewUserInvitationAction(invitationToken: string) {
  return runNextAuthAction(({ service }) => service.previewUserInvitation(invitationToken));
}

export async function acceptUserInvitationAction(input: {
  invitationToken: string;
  email: string;
  displayName: string;
  password: string;
}) {
  return runNextAuthAction(({ service, jar }) => service.acceptUserInvitation(input, jar));
}
