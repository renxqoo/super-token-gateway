import { Field } from '@base-ui/react/field';
import { useRef } from 'react';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { useTranslations } from '../../lib/i18n';
import { AuthFieldFeedback } from './auth-field-feedback';
import { readRegistrationCode, readRegistrationEmail } from './registration-validation';
import type { useRegistrationEmail } from './use-registration-email';

const inputClass =
  'h-12 w-full rounded-xl border-transparent bg-surface-low px-4 text-[15px] text-foreground shadow-none placeholder:text-outline focus-visible:border-transparent focus-visible:bg-card focus-visible:ring-2 focus-visible:ring-brand-secondary/30 data-invalid:border-destructive data-invalid:bg-destructive/10 data-invalid:focus-visible:outline-destructive';

export function RegistrationEmailFields({
  state,
  disabled,
  onEmailChange,
  onCodeChange,
  onSend,
}: {
  state: ReturnType<typeof useRegistrationEmail>;
  disabled: boolean;
  onEmailChange: (value: string) => void;
  onCodeChange: (value: string) => void;
  onSend: () => void;
}) {
  const t = useTranslations('auth');
  const p = useTranslations('authPage');
  const emailActions = useRef<Field.Root.Actions | null>(null);
  const codeActions = useRef<Field.Root.Actions | null>(null);
  const invalidEmail = t('validation.email');
  const invalidCode = t('validation.verificationCode');
  return (
    <>
      <Field.Root
        actionsRef={emailActions}
        name="email"
        disabled={disabled}
        className="grid gap-1.5"
        validate={(value) => (readRegistrationEmail(value) ? null : invalidEmail)}
      >
        <Field.Label className="text-[13.5px] font-medium text-foreground">
          {t('email')}
        </Field.Label>
        <div className="relative flex items-center">
          <Input
            type="text"
            inputMode="email"
            dir="ltr"
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            required
            value={state.email}
            onValueChange={onEmailChange}
            onBlur={() => emailActions.current?.validate()}
            placeholder={t('emailPlaceholder')}
            className={`${inputClass} pe-28`}
          />
          <Button
            type="button"
            className="absolute end-1.5 h-9 min-h-9 shrink-0 rounded-full bg-primary px-3.5 py-0 text-[12.5px] font-semibold whitespace-nowrap text-primary-foreground shadow-none transition-all hover:opacity-90 active:scale-95"
            disabled={disabled || state.addressTaken || state.sending || state.seconds > 0}
            onClick={onSend}
          >
            {sendLabel(state, t)}
          </Button>
        </div>
        <AuthFieldFeedback message={invalidEmail} />
      </Field.Root>
      <Field.Root
        actionsRef={codeActions}
        name="verificationCode"
        disabled={disabled || state.sending}
        className="grid gap-1.5"
        validate={(value) => (readRegistrationCode(value) ? null : invalidCode)}
      >
        <Field.Label className="text-[13.5px] font-medium text-foreground">
          {t('verificationCode')}
        </Field.Label>
        <Input
          type="text"
          dir="ltr"
          autoComplete="one-time-code"
          autoCapitalize="none"
          spellCheck={false}
          required
          value={state.code}
          onValueChange={onCodeChange}
          onBlur={() => codeActions.current?.validate()}
          placeholder={p('verificationCodePlaceholder')}
          className={`${inputClass} font-mono-tabular tracking-wider`}
        />
        <AuthFieldFeedback message={invalidCode} />
        {state.sent && (
          <p
            role="status"
            className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-emerald-700 dark:text-emerald-400"
          >
            <span className="size-1.5 rounded-full bg-emerald-700 dark:bg-emerald-400" />
            <span>{t('verificationSent')}</span>
          </p>
        )}
      </Field.Root>
    </>
  );
}

function sendLabel(
  state: ReturnType<typeof useRegistrationEmail>,
  t: ReturnType<typeof useTranslations<'auth'>>,
) {
  if (state.sending) return t('sendingVerification');
  return state.seconds > 0
    ? t('verificationCountdown', { seconds: state.seconds })
    : t('sendVerification');
}
