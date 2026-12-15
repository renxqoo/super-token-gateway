'use client';

import { Form } from '@base-ui/react/form';
import { Button } from '../../components/ui/button';
import { Icon } from '../../components/ui/icon';
import { useLocaleSwitch, useTranslations } from '../../lib/i18n';
import { Link } from '../../lib/navigation';
import { AuthErrorMessage, getLocalizedAuthError } from './auth-error-message';
import { AuthPasswordField } from './auth-password-field';
import { AuthTextField } from './auth-text-field';
import { useAuthForm } from './use-auth-form';
import { RegistrationEmailFields } from './registration-email-fields';
import { AuthTurnstileField } from './auth-turnstile-field';
import { useEffect, useRef, type RefObject } from 'react';
import type {
  AuthRegistrationInput,
  AuthError,
  AuthResult,
  AuthSession,
  AuthSiteStatus,
} from './auth-contract';

export type AuthMode = 'login' | 'register';

export interface AuthFormProps {
  mode: AuthMode;
  siteStatus?: AuthSiteStatus;
  initialUsername?: string;
  disabled?: boolean;
  registrationRequest?: RefObject<AbortController | null>;
  onRegistrationCapabilitiesChanged?: () => void;
  onSubmit: (input: AuthRegistrationInput) => Promise<AuthResult<AuthSession | null>>;
}

export function AuthForm(props: AuthFormProps) {
  const t = useTranslations('auth');
  const { htmlLang } = useLocaleSwitch();
  const state = useAuthForm(props, htmlLang ?? 'auto');
  const fieldError = getFieldError(state.visibleError);
  const formError = getFormError(state.visibleError);
  const form = useAuthErrorFocus(fieldError, !props.disabled);
  return (
    <Form
      ref={form}
      className="grid gap-4"
      aria-label={t(`${props.mode}.title`)}
      aria-busy={state.pending}
      errors={getFieldMessages(fieldError, { mode: props.mode, password: state.password, t })}
      onFormSubmit={() => void state.submit()}
    >
      {!state.enabled && (
        <p
          role="status"
          className="rounded-xl bg-surface-subtle px-4 py-3 text-sm leading-6 text-muted-foreground"
        >
          {t(props.mode === 'login' ? 'loginDisabled' : 'registrationDisabled')}
        </p>
      )}
      <AuthTextField
        mode={props.mode}
        value={state.username}
        onValueChange={(value) => {
          state.setUsername(value);
          state.clearError('username');
        }}
        disabled={state.fieldsDisabled}
      />
      {state.emailVerification && (
        <RegistrationEmailFields
          state={state.emailVerification}
          disabled={state.fieldsDisabled}
          onEmailChange={state.changeRegistrationEmail}
          onCodeChange={state.changeRegistrationCode}
          onSend={state.sendRegistrationCode}
        />
      )}
      <AuthPasswordField
        mode={props.mode}
        value={state.password}
        onValueChange={(value) => {
          state.setPassword(value);
          state.clearError('password');
        }}
        disabled={state.fieldsDisabled}
      />
      {props.mode === 'login' && props.siteStatus?.passwordResetEnabled !== false && (
        <div className="-mt-2 flex justify-end">
          <Link
            href="/forgot-password"
            className="text-xs font-medium text-brand-secondary transition-colors hover:underline"
          >
            Forgot password?
          </Link>
        </div>
      )}
      {state.verification.required && state.enabled && (
        <AuthTurnstileField {...state.verification} disabled={state.fieldsDisabled} />
      )}
      {formError && (
        <AuthErrorMessage
          error={formError}
          mode={props.mode}
          sendingCode={formError === state.emailVerification?.error}
        />
      )}
      <Button
        disabled={state.submitDisabled}
        type="submit"
        className="mt-2 h-[52px] w-full gap-2 rounded-full bg-primary text-[15px] font-semibold text-primary-foreground shadow-sm transition-all hover:opacity-90 active:scale-[0.99]"
      >
        {t(state.pending ? `${props.mode}.pending` : `${props.mode}.submit`)}
        {!state.pending && (
          <Icon name="arrow-right" className="rtl:rotate-180 [&_svg]:size-[18px]" />
        )}
      </Button>
    </Form>
  );
}

function getFieldError(error: AuthError | null) {
  return error?.field && error.field !== 'turnstile' ? error : null;
}

function getFieldMessages(
  error: AuthError | null,
  {
    mode,
    password,
    t,
  }: { mode: AuthMode; password: string; t: ReturnType<typeof useTranslations<'auth'>> },
) {
  if (!error?.field) return {};
  return { [error.field]: getLocalizedAuthError(error, { mode, password, t }) };
}

function getFormError(error: AuthError | null) {
  if (error?.kind === 'aborted' || (error?.field && error.field !== 'turnstile')) return null;
  return error;
}

function useAuthErrorFocus(error: AuthError | null, active = true) {
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (!active || !error) return;
    const field = error.field && form.current?.elements.namedItem(error.field);
    if (field instanceof HTMLElement) field.focus();
  }, [active, error]);
  return form;
}
