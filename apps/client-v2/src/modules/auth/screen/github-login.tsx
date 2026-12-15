'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { useLocale } from 'next-intl';
import { Button } from '../../../components/ui/button';
import { Icon } from '../../../components/ui/icon';
import { Input } from '../../../components/ui/input';
import { useTranslations } from '../../../lib/i18n';
import { AuthErrorMessage } from '../auth-error-message';
import { runGitHubBrowserMutation } from './github-browser-mutation';
import type { AuthMode } from '../auth-form';
import type { AuthError, AuthResult, AuthSiteStatus, OAuthProviderSummary } from '../auth-contract';
import type { GitHubVerificationMethod } from '../github-login-contract';

export type StartGitHubLogin = (form: FormData) => Promise<AuthResult<string>>;

export interface GitHubVerificationActions {
  beginPasskey: () => Promise<AuthResult<PublicKeyCredentialRequestOptionsJSON>>;
  verify: (input: unknown) => Promise<AuthResult<string>>;
}

function resolveOAuthProviders(status: AuthResult<AuthSiteStatus>): OAuthProviderSummary[] {
  if (!status.ok) return [];
  if (status.data.oauthProviders && status.data.oauthProviders.length > 0) {
    return status.data.oauthProviders;
  }
  const providers: OAuthProviderSummary[] = [];
  if (status.data.githubLoginEnabled) {
    providers.push({ id: 'github', displayName: 'GitHub', allowSignUp: true });
  }
  if (status.data.googleLoginEnabled) {
    providers.push({ id: 'google', displayName: 'Google', allowSignUp: true });
  }
  return providers;
}

function GoogleMark() {
  return (
    <svg viewBox="0 0 24 24" className="size-5 shrink-0" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M21.805 10.023H12v4.14h5.612c-.242 1.335-.98 2.467-2.092 3.224v2.675h3.384c1.98-1.823 3.124-4.51 3.124-7.702 0-.772-.07-1.514-.223-2.337Z"
      />
      <path
        fill="#34A853"
        d="M12 22c2.756 0 5.068-.913 6.757-2.473l-3.384-2.675c-.938.63-2.138 1.002-3.373 1.002-2.596 0-4.795-1.753-5.58-4.108H2.928v2.758C4.61 19.845 8.034 22 12 22Z"
      />
      <path
        fill="#FBBC05"
        d="M6.42 13.746A5.996 5.996 0 0 1 6.103 12c0-.606.11-1.195.317-1.746V7.496H2.928A9.997 9.997 0 0 0 2 12c0 1.613.387 3.14 1.072 4.504l3.348-2.758Z"
      />
      <path
        fill="#EA4335"
        d="M12 6.146c1.498 0 2.842.515 3.9 1.525l2.926-2.926C17.064 3.095 14.753 2 12 2 8.034 2 4.61 4.155 2.928 7.496l3.492 2.758C7.205 7.9 9.404 6.146 12 6.146Z"
      />
    </svg>
  );
}

export function GitHubLoginOption({
  mode = 'login',
  start,
  target,
  status,
  stage,
  verification,
}: {
  mode?: AuthMode;
  start: StartGitHubLogin;
  target: string;
  status: AuthResult<AuthSiteStatus>;
  stage: string | null;
  verification?: GitHubVerificationMethod[];
}) {
  const t = useTranslations('auth');
  const profile = useTranslations('console.profile');
  const providers = resolveOAuthProviders(status).filter((item) =>
    mode === 'register' ? item.allowSignUp : true,
  );
  return (
    <>
      {stage === 'existing' && (
        <p role="alert" className="mb-4 rounded-xl bg-surface-subtle p-3.5 text-sm text-foreground">
          {t('login.submit')} → {profile('title')} → OAuth
        </p>
      )}
      {(stage === 'failed' || (stage === 'verify' && !verification?.length)) && (
        <div className="mb-4">
          <AuthErrorMessage error={{ kind: 'business' }} />
        </div>
      )}
      {providers.length > 0 && stage !== 'existing' && (
        <OAuthLoginButtons mode={mode} providers={providers} start={start} target={target} />
      )}
    </>
  );
}

function OAuthLoginButtons({
  mode,
  providers,
  start,
  target,
}: {
  mode: AuthMode;
  providers: OAuthProviderSummary[];
  start: StartGitHubLogin;
  target: string;
}) {
  const locale = useLocale();
  const p = useTranslations('authPage');
  const [pendingProvider, setPendingProvider] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<AuthError | null>(null);
  function authorize(form: FormData) {
    setError(null);
    const rawProvider = form.get('provider');
    const provider = typeof rawProvider === 'string' && rawProvider ? rawProvider : 'github';
    setPendingProvider(provider);
    startTransition(async () => {
      const result = await runGitHubBrowserMutation(() => start(form), false);
      if (result.ok) window.location.assign(result.data);
      else {
        setPendingProvider(null);
        setError({ kind: result.error.kind });
      }
    });
  }
  return (
    <div className="mb-6">
      <div className="grid gap-2.5">
        {error && <AuthErrorMessage error={error} />}
        {providers.map((provider) => (
          <form key={provider.id} action={authorize}>
            <input type="hidden" name="locale" value={locale} />
            <input type="hidden" name="next" value={target} />
            <input type="hidden" name="provider" value={provider.id} />
            <Button
              type="submit"
              variant="ghost"
              size="lg"
              data-oauth-provider={provider.id}
              className="h-12 w-full gap-2.5 rounded-xl bg-surface-low text-[15px] font-medium text-foreground transition-colors hover:bg-surface-container active:scale-[0.99]"
              disabled={pending}
            >
              {provider.id === 'google' ? (
                <GoogleMark />
              ) : (
                <Icon name="github" className="[&_svg]:size-5" />
              )}
              <span>
                {provider.id === 'github'
                  ? p('continueWithGitHub')
                  : p('continueWithGitHub').replace(/GitHub/gi, provider.displayName)}
              </span>
              {pending && pendingProvider === provider.id && <span className="sr-only">...</span>}
            </Button>
          </form>
        ))}
      </div>
      <div className="mt-6 flex items-center gap-3.5">
        <div className="h-px flex-1 bg-surface-container" />
        <span className="text-[12.5px] font-medium whitespace-nowrap text-outline">
          {p(mode === 'login' ? 'loginDivider' : 'registerDivider')}
        </span>
        <div className="h-px flex-1 bg-surface-container" />
      </div>
    </div>
  );
}

export function GitHubLoginVerification({
  actions,
  methods,
}: {
  actions: GitHubVerificationActions;
  methods: GitHubVerificationMethod[];
}) {
  const t = useTranslations('auth');
  const profile = useTranslations('console.profile');
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<AuthError | null>(null);
  const passkeyRequest = useRef<AbortController | null>(null);
  useEffect(() => () => passkeyRequest.current?.abort(), []);

  function verify(code?: string) {
    setError(null);
    startTransition(async () => {
      let input: unknown = code;
      if (code === undefined) {
        if (typeof globalThis.PublicKeyCredential?.parseRequestOptionsFromJSON !== 'function') {
          setError({ kind: 'unsupported' });
          return;
        }
        passkeyRequest.current?.abort();
        const controller = new AbortController();
        passkeyRequest.current = controller;
        const options = await runGitHubBrowserMutation(actions.beginPasskey, false);
        if (controller.signal.aborted) return;
        if (!options.ok) {
          setError({ kind: options.error.kind });
          return;
        }
        try {
          const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(options.data);
          const credential = await navigator.credentials.get({
            publicKey,
            signal: controller.signal,
          });
          if (!(credential instanceof PublicKeyCredential)) {
            setError({ kind: 'business' });
            return;
          }
          input = credential.toJSON();
        } catch {
          if (!controller.signal.aborted) setError({ kind: 'business' });
          return;
        } finally {
          if (passkeyRequest.current === controller) passkeyRequest.current = null;
        }
        if (controller.signal.aborted) return;
      }
      const result = await runGitHubBrowserMutation(() => actions.verify(input));
      if (result.ok) window.location.replace(result.data);
      else setError({ kind: result.error.kind });
    });
  }

  return (
    <div className="grid gap-4">
      {error && <AuthErrorMessage error={error} />}
      {methods.includes('2fa') && (
        <form
          className="grid gap-4"
          action={(form) => {
            const code = form.get('code');
            verify(typeof code === 'string' ? code.trim() : '');
          }}
        >
          <label className="grid gap-1.5 text-xs font-semibold text-foreground">
            {t('verificationCode')}
            <Input
              name="code"
              className="h-12 rounded-xl border-transparent bg-surface-subtle px-4 font-mono-tabular text-sm shadow-none focus-visible:border-brand-sky/45 focus-visible:bg-card"
              autoComplete="one-time-code"
              autoCapitalize="none"
              spellCheck={false}
              required
              maxLength={32}
              disabled={pending}
            />
          </label>
          <Button
            type="submit"
            size="lg"
            className="h-12 w-full rounded-full bg-primary text-sm font-semibold text-primary-foreground"
            disabled={pending}
          >
            {t(pending ? 'login.pending' : 'login.submit')}
          </Button>
        </form>
      )}
      {methods.includes('passkey') && (
        <Button
          variant="ghost"
          size="lg"
          className="h-12 w-full rounded-xl bg-surface-subtle font-semibold text-foreground hover:bg-surface-hover"
          disabled={pending}
          onClick={() => verify()}
        >
          {profile('passkey')}
        </Button>
      )}
    </div>
  );
}
