'use client';

import { useEffect, useRef, useState, type SubmitEvent } from 'react';
import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import { toast } from '../../../components/ui/toast';
import { useTranslations } from '../../../lib/i18n';
import {
  callAuthAction,
  isValidAuthPassword,
  isValidRegistrationPassword,
  useAuth,
  usePasswordChange,
  type AuthError,
  type AuthResult,
  type PasswordChangeInput,
  type PasswordChangeResult,
  type PasswordPasskeyChallenge,
  type PasswordVerification,
  type PasswordVerificationMethod,
} from '../../auth';

export interface PasswordActions {
  beginPasskey: () => Promise<AuthResult<PasswordPasskeyChallenge>>;
  changePassword: (input: PasswordChangeInput) => Promise<AuthResult<PasswordChangeResult>>;
}

function passwordError(error: AuthError, method: PasswordVerificationMethod) {
  switch (error.upstreamCode) {
    case 'CURRENT_PASSWORD_INVALID':
      return 'currentPasswordInvalid';
    case 'SECURITY_VERIFICATION_FAILED':
      return method === 'password' ? 'currentPasswordInvalid' : 'verificationFailed';
    case 'SECURITY_VERIFICATION_LOCKED':
    case 'SECURITY_METHOD_UNAVAILABLE':
    case 'PASSKEY_RP_ID_UNAVAILABLE':
      return 'verificationUnavailable';
    case 'AUTH_FLOW_INVALID':
    case 'SECURITY_PROOF_REQUIRED':
    case 'SECURITY_PROOF_EXPIRED':
    case 'SECURITY_PROOF_CONSUMED':
      return 'verificationFailed';
    case 'PASSWORD_POLICY_REJECTED':
      return 'passwordRejected';
    case 'PASSWORD_CHANGE_UNCONFIRMED':
      return 'changeUnconfirmed';
    default:
      return null;
  }
}

export function AccountPasswordForm({
  methods,
  actions,
  onSuccess,
}: {
  methods: PasswordVerificationMethod[];
  actions: PasswordActions;
  onSuccess: () => void;
}) {
  const t = useTranslations('console.profile');
  const auth = useTranslations('auth');
  const { restore } = useAuth();
  const changePassword = usePasswordChange();
  const [method, setMethod] = useState(methods[0]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const active = useRef<AbortController | null>(null);

  useEffect(() => () => active.current?.abort(), []);

  function reportError(err: AuthError) {
    const key = passwordError(err, method);
    setError(key ? t(key) : auth(`errors.${err.kind}`));
    if (err.kind === 'unauthenticated' || err.kind === 'session-changed') void restore();
  }

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (active.current) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const currentPassword = fields.get('currentPassword');
    const newPassword = fields.get('newPassword');
    const fieldError = validateForm(currentPassword, newPassword, fields.get('confirmPassword'));
    if (fieldError) {
      setError(
        fieldError === 'passwordTooShort' ? auth('validation.registerPassword') : t(fieldError),
      );
      return;
    }
    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string') return;

    const operation = new AbortController();
    active.current = operation;
    setPending(true);
    setError(undefined);
    try {
      const proof = await prepareVerification(method, fields.get('code'), {
        beginPasskey: actions.beginPasskey,
        signal: operation.signal,
      });
      if (operation.signal.aborted) return;
      if (!proof.ok) {
        reportError(proof.error);
        return;
      }
      const input = { currentPassword, newPassword, verification: proof.data };
      const result = await changePassword(async () => {
        const changed = await callAuthAction(() => actions.changePassword(input));
        if (changed.ok && !operation.signal.aborted)
          toast.add({
            title: t(changed.data.session ? 'passwordChanged' : 'signInAgain'),
            description: changed.data.notificationWarning ? t('notificationWarning') : undefined,
            type: 'success',
          });
        return changed;
      }, operation.signal);
      if (operation.signal.aborted) return;
      if (result.ok) onSuccess();
      else reportError(result.error);
    } finally {
      active.current = null;
      if (!operation.signal.aborted) setPending(false);
    }
  }

  return (
    <form method="post" className="space-y-4" onSubmit={(event) => void submit(event)}>
      <fieldset disabled={pending} className="space-y-4">
        <PasswordInput
          name="currentPassword"
          label={t('currentPassword')}
          autoComplete="current-password"
        />
        <PasswordInput name="newPassword" label={t('newPassword')} autoComplete="new-password" />
        <PasswordInput
          name="confirmPassword"
          label={t('confirmPassword')}
          autoComplete="new-password"
        />
        {methods.length > 1 && (
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">{t('verificationMethod')}</legend>
            {methods.map((option) => (
              <label key={option} className="flex items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="method"
                  checked={method === option}
                  onChange={() => setMethod(option)}
                />
                {option === 'password'
                  ? t('currentPassword')
                  : t(option === '2fa' ? 'twoFactor' : 'passkey')}
              </label>
            ))}
          </fieldset>
        )}
        {method === '2fa' && (
          <label className="grid gap-2 text-sm font-medium">
            {t('twoFactor')}
            <Input
              name="code"
              autoComplete="one-time-code"
              spellCheck={false}
              required
              maxLength={64}
            />
          </label>
        )}
      </fieldset>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end">
        <Button type="submit" disabled={pending}>
          {t(pending ? 'changingPassword' : 'changePassword')}
        </Button>
      </div>
    </form>
  );
}

function PasswordInput({
  name,
  label,
  autoComplete,
}: {
  name: string;
  label: string;
  autoComplete: string;
}) {
  return (
    <label className="grid gap-2 text-sm font-medium">
      {label}
      <Input name={name} type="password" autoComplete={autoComplete} required />
    </label>
  );
}

function validateForm(current: unknown, next: unknown, confirmation: unknown) {
  if (!isValidAuthPassword(current)) return 'currentPasswordInvalid';
  if (!isValidRegistrationPassword(next)) return 'passwordTooShort';
  if (current === next) return 'passwordSame';
  if (next !== confirmation) return 'passwordMismatch';
  return null;
}

export async function prepareVerification(
  method: PasswordVerificationMethod,
  code: FormDataEntryValue | null,
  { beginPasskey, signal }: { beginPasskey: PasswordActions['beginPasskey']; signal: AbortSignal },
): Promise<AuthResult<PasswordVerification>> {
  if (method === 'password') return { ok: true, data: { method } };
  if (method === '2fa')
    return typeof code === 'string' && code.trim()
      ? { ok: true, data: { method, code } }
      : { ok: false, error: { kind: 'validation' } };
  if (typeof globalThis.PublicKeyCredential?.parseRequestOptionsFromJSON !== 'function')
    return {
      ok: false,
      error: { kind: 'unsupported', upstreamCode: 'SECURITY_METHOD_UNAVAILABLE' },
    };
  const start = await callAuthAction(beginPasskey);
  if (!start.ok) return start;
  try {
    const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(start.data.options);
    const assertion = await navigator.credentials.get({ publicKey, signal });
    if (assertion instanceof PublicKeyCredential) {
      const credential = assertion.toJSON();
      if (isAuthenticationResponse(credential))
        return {
          ok: true,
          data: {
            method,
            flowToken: start.data.flowToken,
            credential,
          },
        };
    }
  } catch {
    if (signal.aborted) return { ok: false, error: { kind: 'aborted' } };
  }
  return {
    ok: false,
    error: { kind: 'verification-required', upstreamCode: 'SECURITY_VERIFICATION_FAILED' },
  };
}

function isAuthenticationResponse(
  credential: ReturnType<PublicKeyCredential['toJSON']>,
): credential is AuthenticationResponseJSON {
  return 'signature' in credential.response;
}
