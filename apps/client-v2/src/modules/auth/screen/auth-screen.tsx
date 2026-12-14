'use client';

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useRouter } from '../../../lib/navigation';
import { useTranslations } from '../../../lib/i18n';
import { SiteFrame } from '../../../components/layout/site-frame';
import { toast } from '../../../components/ui/toast';
import { AuthPage } from '../auth-page';
import type { AuthShowcaseRate } from '../auth-showcase';
import { registrationOutcome } from '../auth-contract';
import type { GitHubVerificationMethod } from '../github-login-contract';
import {
  GitHubLoginOption,
  GitHubLoginVerification,
  type StartGitHubLogin,
  type GitHubVerificationActions,
} from './github-login';
import { AuthSessionStatus } from '../auth-session-status';
import { callAuthAction } from '../call-auth-action';
import { getAuthReturnTo } from '../get-auth-return-to';
import { useAuth } from '../session';
import type { AuthMode } from '../auth-form';
import type {
  AuthResult,
  AuthSession,
  AuthSiteStatus,
  AuthRegistrationInput,
} from '../auth-contract';
import type { AuthScreenActions } from './auth-screen-actions';
import { useAuthSiteStatus } from './use-auth-site-status';
import { isRegistrationCapabilityError, registrationModeError } from '../registration-policy';
import { validateAuthSubmission } from './validate-auth-submission';

export function AuthScreen({
  mode,
  siteStatus,
  siteStatusUpdatedAt,
  actions,
  startGitHub,
  githubVerification,
  showcaseRates,
}: {
  actions: AuthScreenActions;
  startGitHub?: StartGitHubLogin;
  githubVerification?: { actions: GitHubVerificationActions; methods: GitHubVerificationMethod[] };
  mode: AuthMode;
  showcaseRates?: readonly AuthShowcaseRate[];
  siteStatus: AuthResult<AuthSiteStatus>;
  siteStatusUpdatedAt: number;
}) {
  const router = useRouter();
  const search = useSearchParams();
  const auth = useAuth();
  const t = useTranslations('auth');
  const status = useAuthSiteStatus(siteStatus, siteStatusUpdatedAt);
  const target = getAuthReturnTo(search.get('next'));
  const [initiallyAuthenticated] = useState(auth.isLogin);
  const autoRedirect =
    auth.isLogin &&
    auth.sessionOrigin !== 'cancelled-login' &&
    (initiallyAuthenticated || auth.sessionOrigin !== 'login');
  const waiting = auth.status === 'restoring' || autoRedirect;
  const registrationRequest = useRef<AbortController | null>(null);
  const submission = useRef({
    active: false,
    epoch: 0,
    scope: '',
    controller: null as AbortController | null,
  });
  function cancelInFlight() {
    submission.current.epoch++;
    submission.current.controller?.abort();
    registrationRequest.current?.abort();
    status.cancel();
  }
  const cancelNavigation = useEffectEvent(cancelInFlight);
  useEffect(() => {
    const { current } = submission;
    current.active = true;
    current.scope = `${mode}:${target}`;
    current.epoch++;
    const cancel = () => cancelNavigation();
    window.addEventListener('popstate', cancel);
    return () => {
      current.active = false;
      cancel();
      window.removeEventListener('popstate', cancel);
    };
  }, [mode, target]);
  useEffect(() => {
    if (autoRedirect) router.replace(target);
  }, [autoRedirect, router, target]);
  function isCurrentSubmission(epoch: number) {
    const { current } = submission;
    return current.active && current.epoch === epoch && current.scope === `${mode}:${target}`;
  }
  async function submit(input: AuthRegistrationInput): Promise<AuthResult<AuthSession | null>> {
    const expected = ++submission.current.epoch;
    submission.current.controller?.abort();
    const controller = new AbortController();
    submission.current.controller = controller;
    const options = status.status.ok ? status.status : await status.retry();
    if (!isCurrentSubmission(expected)) return { ok: false, error: { kind: 'aborted' } };
    if (!options.ok) return options;
    const validation = validateAuthSubmission(mode, options.data, input.turnstileToken);
    if (!validation.ok) return validation;
    if (mode === 'login') {
      const result = await auth.login(input, controller.signal);
      if (!isCurrentSubmission(expected)) return { ok: false, error: { kind: 'aborted' } };
      if (result.ok) router.replace(target);
      return result;
    }
    const modeError = registrationModeError(options.data, input.emailVerification);
    if (modeError) return { ok: false, error: modeError };
    const result = await callAuthAction(() => actions.registerAuthAction(input), {
      kind: 'network',
      upstreamCode: registrationOutcome.accountUnknown,
    });
    if (!isCurrentSubmission(expected)) return { ok: false, error: { kind: 'aborted' } };
    if (!result.ok && isRegistrationCapabilityError(result.error)) {
      await status.retry();
      if (!isCurrentSubmission(expected)) return { ok: false, error: { kind: 'aborted' } };
    }
    if (result.ok) {
      auth.rememberRegistration(input.username);
      toast.add({ title: t('registerSuccess'), type: 'success' });
      router.replace(`/login?next=${encodeURIComponent(target)}`);
    }
    return result;
  }
  return (
    <SiteFrame standalone onNavigate={cancelInFlight}>
      {waiting && (
        <AuthSessionStatus
          status={auth.status}
          error={auth.error}
          onRetry={() => void auth.restore()}
        />
      )}
      <div
        hidden={waiting}
        inert={waiting}
        className={waiting ? undefined : 'flex min-h-0 flex-1 flex-col'}
      >
        <AuthPage
          mode={mode}
          switchHref={`${mode === 'login' ? '/register' : '/login'}?next=${encodeURIComponent(target)}`}
          showcaseRates={showcaseRates}
          siteStatus={status.status}
          initialUsername={auth.registeredUsername}
          disabled={waiting}
          alternateForm={
            githubVerification?.methods.length ? (
              <GitHubLoginVerification {...githubVerification} />
            ) : undefined
          }
          loginOption={
            startGitHub && (
              <GitHubLoginOption
                mode={mode}
                start={startGitHub}
                target={target}
                status={status.status}
                stage={mode === 'login' ? search.get('github') : null}
                verification={githubVerification?.methods}
              />
            )
          }
          onNavigate={cancelInFlight}
          registrationRequest={registrationRequest}
          onRegistrationCapabilitiesChanged={() => {
            void status.retry();
          }}
          onSubmit={submit}
        />
      </div>
    </SiteFrame>
  );
}
