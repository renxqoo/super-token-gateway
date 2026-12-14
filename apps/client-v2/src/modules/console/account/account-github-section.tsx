'use client';

import { localizedPath } from '../../../lib/localized-path';
import { useEffect, useRef, useState, type SubmitEvent } from 'react';
import { Link2 } from 'lucide-react';
import { Button } from '../../../components/ui/button';
import { Card } from '../../../components/ui/card';
import { Input } from '../../../components/ui/input';
import { useLocale, useTranslations } from '../../../lib/i18n';
import {
  AuthErrorMessage,
  callAuthAction,
  isValidRegistrationPassword,
  runGitHubBrowserMutation,
  usePasswordChange,
  type AccountProfile,
  type AuthError,
  type AuthResult,
  type GitHubAccountRequest,
  type PasswordChangeResult,
  type PasswordPasskeyChallenge,
  type PasswordVerificationMethod,
} from '../../auth';
import { prepareVerification } from './account-password-form';

export interface GitHubAccountActions {
  start(locale: string, request: GitHubAccountRequest): Promise<AuthResult<string>>;
  beginPasskey(): Promise<AuthResult<PasswordPasskeyChallenge>>;
  setPassword(password: string): Promise<AuthResult<PasswordChangeResult>>;
}

export function AccountGitHubSection({
  options,
  stage,
  hasPasswordProof,
  actions,
}: {
  options: NonNullable<AccountProfile['github']>;
  stage?: string;
  hasPasswordProof: boolean;
  actions: GitHubAccountActions;
}) {
  const t = useTranslations('console.profile');
  const showError = stage === 'failed' || (stage === 'verified' && !hasPasswordProof);
  return (
    <Card className="ambient-card space-y-5 rounded-[24px] border-0 p-6">
      <div className="flex items-center gap-3">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-surface-low text-foreground">
          <Link2 className="size-4" aria-hidden="true" />
        </div>
        <h2 className="text-base font-bold tracking-tight text-foreground">GitHub</h2>
      </div>
      {showError && <AuthErrorMessage error={{ kind: 'business' }} />}
      {!options.linked &&
        (options.bindingMethods.length > 0 ? (
          <BindGitHubForm actions={actions} methods={options.bindingMethods} />
        ) : (
          <p className="text-sm text-muted-foreground">{t('verificationUnavailable')}</p>
        ))}
      {options.canSetPassword && (
        <GitHubPasswordForm actions={actions} verified={hasPasswordProof} />
      )}
    </Card>
  );
}

function BindGitHubForm({
  actions,
  methods,
}: {
  actions: GitHubAccountActions;
  methods: PasswordVerificationMethod[];
}) {
  const t = useTranslations('console');
  const locale = useLocale();
  const [method, setMethod] = useState(methods[0]);
  const submission = useGitHubAccountSubmission();
  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    void submission.run(async (signal) => {
      const verification = await prepareVerification(method, fields.get('code'), {
        beginPasskey: () => actions.beginPasskey(),
        signal,
      });
      if (!verification.ok || signal.aborted) return verification;
      const password = fields.get('password');
      const result = await runGitHubBrowserMutation(
        () =>
          actions.start(locale, {
            intent: 'bind',
            verification: verification.data,
            currentPassword: typeof password === 'string' ? password : '',
          }),
        false,
      );
      if (result.ok && !signal.aborted) window.location.assign(result.data);
      return result;
    });
  }
  return (
    <form className="space-y-3" onSubmit={submit}>
      {submission.error && <AuthErrorMessage error={submission.error} />}
      <fieldset className="space-y-3" disabled={submission.pending}>
        <legend className="mb-2 text-xs font-semibold tracking-wider text-text-tertiary uppercase">
          {t('profile.verificationMethod')}
        </legend>
        {methods.length > 1 && (
          <GitHubBindMethods methods={methods} method={method} setMethod={setMethod} />
        )}
        <GitHubBindInput method={method} />
        <Button
          type="submit"
          className="h-9.5 rounded-full bg-inverse-surface px-4 text-xs font-semibold text-surface-lowest hover:opacity-90"
        >
          {t('keyPage.saveChanges')}
        </Button>
      </fieldset>
    </form>
  );
}

function GitHubBindMethods({
  methods,
  method,
  setMethod,
}: {
  methods: PasswordVerificationMethod[];
  method: PasswordVerificationMethod;
  setMethod: (value: PasswordVerificationMethod) => void;
}) {
  const t = useTranslations('console.profile');
  return methods.map((option) => (
    <label key={option} className="flex items-center gap-2 text-sm">
      <input
        type="radio"
        name="method"
        checked={method === option}
        onChange={() => setMethod(option)}
      />
      {t(verificationLabel(option))}
    </label>
  ));
}

function verificationLabel(method: PasswordVerificationMethod) {
  if (method === 'password') return 'currentPassword';
  if (method === '2fa') return 'twoFactor';
  return 'passkey';
}

function GitHubBindInput({ method }: { method: PasswordVerificationMethod }) {
  const t = useTranslations('console.profile');
  if (method === 'passkey') return <p className="text-sm">{t('passkey')}</p>;
  return (
    <label className="grid max-w-md gap-2 text-xs font-semibold text-foreground">
      {t(verificationLabel(method))}
      {method === 'password' ? (
        <Input
          name="password"
          type="password"
          autoComplete="current-password"
          required
          className="h-11 rounded-xl border-0 bg-surface-low px-3.5 text-sm shadow-none focus-visible:bg-card focus-visible:ring-2 focus-visible:ring-brand-secondary/30"
        />
      ) : (
        <Input
          name="code"
          autoComplete="one-time-code"
          maxLength={64}
          spellCheck={false}
          required
          className="h-11 rounded-xl border-0 bg-surface-low px-3.5 text-sm shadow-none focus-visible:bg-card focus-visible:ring-2 focus-visible:ring-brand-secondary/30"
        />
      )}
    </label>
  );
}

function GitHubPasswordForm({
  actions,
  verified,
}: {
  actions: GitHubAccountActions;
  verified: boolean;
}) {
  const t = useTranslations('console');
  const locale = useLocale();
  const changePassword = usePasswordChange();
  const submission = useGitHubAccountSubmission();
  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    void submission.run(async (signal) => {
      if (!verified) {
        const result = await runGitHubBrowserMutation(
          () => actions.start(locale, { intent: 'verify' }),
          false,
        );
        if (result.ok && !signal.aborted) window.location.assign(result.data);
        return result;
      }
      const password = fields.get('password');
      if (!isValidRegistrationPassword(password) || password !== fields.get('confirmPassword'))
        return { ok: false, error: { kind: 'validation' } };
      const result = await changePassword(
        () => callAuthAction(() => actions.setPassword(password)),
        signal,
      );
      if (result.ok && !signal.aborted)
        window.location.replace(
          result.data.session
            ? localizedPath(locale, '/console/profile')
            : localizedPath(locale, '/login?next=%2Fconsole%2Fprofile'),
        );
      return result;
    });
  }
  return (
    <form className="space-y-3" onSubmit={submit}>
      {submission.error && <AuthErrorMessage error={submission.error} />}
      <fieldset className="space-y-3" disabled={submission.pending}>
        {verified && (
          <>
            <label className="grid max-w-md gap-2 text-xs font-semibold text-foreground">
              {t('profile.newPassword')}
              <Input
                name="password"
                type="password"
                autoComplete="new-password"
                required
                className="h-11 rounded-xl border-0 bg-surface-low px-3.5 text-sm shadow-none focus-visible:bg-card focus-visible:ring-2 focus-visible:ring-brand-secondary/30"
              />
            </label>
            <label className="grid max-w-md gap-2 text-xs font-semibold text-foreground">
              {t('profile.confirmPassword')}
              <Input
                name="confirmPassword"
                type="password"
                autoComplete="new-password"
                required
                className="h-11 rounded-xl border-0 bg-surface-low px-3.5 text-sm shadow-none focus-visible:bg-card focus-visible:ring-2 focus-visible:ring-brand-secondary/30"
              />
            </label>
          </>
        )}
        <Button
          type="submit"
          variant="ghost"
          className="h-9.5 rounded-full bg-surface-low px-4 text-xs font-semibold text-foreground hover:bg-surface-container"
        >
          {t(verified ? 'keyPage.saveChanges' : 'profile.newPassword')}
        </Button>
      </fieldset>
    </form>
  );
}

function useGitHubAccountSubmission() {
  const active = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<AuthError | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  async function run(operation: (signal: AbortSignal) => Promise<AuthResult<unknown>>) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    setError(null);
    try {
      const result = await operation(controller.signal);
      if (!result.ok && !controller.signal.aborted) setError({ kind: result.error.kind });
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }
  return { run, pending, error };
}
