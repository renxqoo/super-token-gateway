import { useRef } from 'react';
import { Field } from '@base-ui/react/field';
import { Input } from '../../components/ui/input';
import { useTranslations } from '../../lib/i18n';
import { isValidAuthUsername, isValidRegistrationUsername } from './auth-credential-validation';
import type { AuthMode } from './auth-form';
import { getAuthFieldErrorKey } from './auth-field-error-key';
import { AuthFieldFeedback } from './auth-field-feedback';

export function AuthTextField({
  value,
  onValueChange,
  disabled,
  mode = 'login',
}: {
  value: string;
  onValueChange: (value: string) => void;
  disabled?: boolean;
  mode?: AuthMode;
}) {
  const t = useTranslations('auth');
  const p = useTranslations('authPage');
  const actions = useRef<Field.Root.Actions | null>(null);
  const errorMessage = t(getAuthFieldErrorKey('username', mode));
  const validate = mode === 'register' ? isValidRegistrationUsername : isValidAuthUsername;
  return (
    <Field.Root
      actionsRef={actions}
      name="username"
      className="grid gap-1.5"
      disabled={disabled}
      validate={(input) => (validate(input) ? null : errorMessage)}
    >
      <div className="flex items-center justify-between gap-2">
        <Field.Label className="text-[13.5px] font-medium text-foreground">
          {t('username')}
        </Field.Label>
        {mode === 'register' && (
          <span className="text-[12px] text-outline">{p('usernameHint')}</span>
        )}
      </div>
      <Input
        type="text"
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        inputMode="text"
        required
        onBlur={() => actions.current?.validate()}
        value={value}
        onValueChange={onValueChange}
        placeholder={t('usernamePlaceholder')}
        className="h-12 w-full rounded-xl border-transparent bg-surface-low px-4 text-[15px] text-foreground shadow-none placeholder:text-outline focus-visible:border-transparent focus-visible:bg-card focus-visible:ring-2 focus-visible:ring-brand-secondary/30 data-invalid:border-destructive data-invalid:bg-destructive/10 data-invalid:focus-visible:outline-destructive"
      />
      <AuthFieldFeedback message={errorMessage} />
    </Field.Root>
  );
}
