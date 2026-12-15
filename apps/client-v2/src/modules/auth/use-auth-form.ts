import { useEffect, useRef, useState } from 'react';
import type { AuthFormProps } from './auth-form';
import type { AuthError, AuthRegistrationInput, AuthSession, AuthResult } from './auth-contract';
import { useAuthTurnstile } from './use-auth-turnstile';
import { useRegistrationEmail } from './use-registration-email';
import { passwordRegistrationEnabled, registrationChangedError } from './registration-policy';
import { readEmailVerification } from './registration-validation';

export function useAuthForm(props: AuthFormProps, language = 'auto') {
  const state = useAuthFormState(props.initialUsername);
  const enabled = isEnabled(props);
  const disabled = !enabled || Boolean(props.disabled);
  const emailVerification = useEmailVerification(props, { enabled, disabled }, state.setError);
  const verification = useAuthTurnstile({
    siteKey: props.siteStatus?.turnstile?.siteKey,
    action: props.mode,
    language,
    active: !disabled,
  });
  const blocked = disabled || Boolean(emailVerification?.sending);
  return {
    username: state.username,
    password: state.password,
    pending: state.pending,
    setUsername: state.setUsername,
    setPassword: state.setPassword,
    enabled,
    fieldsDisabled: state.pending || disabled,
    submitDisabled: state.pending || blocked || !verification.ready,
    verification: {
      containerRef: verification.containerRef,
      phase: verification.phase,
      reset: verification.reset,
      required: verification.required,
    },
    ...registrationFields(state, emailVerification),
    visibleError: visibleError(state.error, verification.ready) ?? emailVerification?.error ?? null,
    clearError: state.clearError,
    submit: () =>
      submitAuthForm(props, state, { blocked, verification, registration: emailVerification }),
  };
}

function isEnabled({ mode, siteStatus }: AuthFormProps) {
  if (!siteStatus) return true;
  return mode === 'login'
    ? siteStatus.passwordLoginEnabled
    : passwordRegistrationEnabled(siteStatus);
}

function visibleError(error: AuthError | null, verified: boolean) {
  return error?.field === 'turnstile' && verified ? null : error;
}

function registrationFields(
  state: ReturnType<typeof useAuthFormState>,
  registration: ReturnType<typeof useRegistrationEmail> | null,
) {
  return {
    emailVerification: registration,
    changeRegistrationEmail(this: void, email: string) {
      registration?.changeEmail(email);
      state.clearError('email', 'verificationCode');
    },
    changeRegistrationCode(this: void, code: string) {
      registration?.setCode(code);
      state.clearError('verificationCode');
    },
    sendRegistrationCode(this: void) {
      if (state.submitting.current) return;
      state.clearError('email', 'verificationCode');
      void registration?.send();
    },
  };
}

function useAuthFormState(initialUsername = '') {
  const [username, setUsername] = useState(initialUsername);
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<AuthError | null>(null);
  const mounted = useRef(true);
  const submitting = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return {
    username,
    password,
    pending,
    error,
    setUsername,
    setPassword,
    setPending,
    setError,
    clearError: (...fields: NonNullable<AuthError['field']>[]) => {
      setError((previous) =>
        fields.length > 0 && previous?.field && !fields.includes(previous.field) ? previous : null,
      );
    },
    mounted,
    submitting,
  };
}

async function submitAuthForm(
  props: AuthFormProps,
  state: ReturnType<typeof useAuthFormState>,
  {
    blocked,
    verification,
    registration,
  }: {
    blocked: boolean;
    verification: ReturnType<typeof useAuthTurnstile>;
    registration: ReturnType<typeof useRegistrationEmail> | null;
  },
) {
  if (state.submitting.current || blocked) return;
  const turnstileToken = verification.getToken();
  if (verification.required && !turnstileToken) return;
  const email = registration
    ? readEmailVerification(registration)
    : ({ ok: true, data: undefined } as const);
  if (!email.ok) return state.setError(email.error);
  state.submitting.current = true;
  state.setPending(true);
  state.setError(null);
  let succeeded = false;
  try {
    const result = await props.onSubmit(formInput(state, { email: email.data, turnstileToken }));
    if (!state.mounted.current) return;
    succeeded = result.ok;
    applySubmissionResult(result, state, registration);
  } catch {
    if (state.mounted.current) state.setError({ kind: 'network' });
  } finally {
    state.submitting.current = succeeded;
    if (state.mounted.current) {
      state.setPending(succeeded);
      if (!succeeded && verification.required) verification.reset();
    }
  }
}

function useEmailVerification(
  props: AuthFormProps,
  { enabled, disabled }: { enabled: boolean; disabled: boolean },
  setError: (error: AuthError) => void,
) {
  const required =
    enabled && props.mode === 'register' && props.siteStatus?.emailVerificationRequired === true;
  const registration = useRegistrationEmail(required && !disabled, {
    request: props.registrationRequest,
    onCapabilitiesChanged() {
      setError(registrationChangedError);
      props.onRegistrationCapabilitiesChanged?.();
    },
  });
  return required ? registration : null;
}

function formInput(
  { username, password }: { username: string; password: string },
  {
    email,
    turnstileToken,
  }: { email: AuthRegistrationInput['emailVerification']; turnstileToken: string | null },
): AuthRegistrationInput {
  return {
    username,
    password,
    ...(email ? { emailVerification: email } : {}),
    ...(turnstileToken ? { turnstileToken } : {}),
  };
}

function applySubmissionResult(
  result: AuthResult<AuthSession | null>,
  state: ReturnType<typeof useAuthFormState>,
  registration: ReturnType<typeof useRegistrationEmail> | null,
) {
  if (result.ok) {
    state.setPassword('');
    registration?.setCode('');
  } else if (!registration?.rememberOccupied(result.error)) {
    state.setError(result.error);
  }
}
