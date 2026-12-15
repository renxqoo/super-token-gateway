'use client';

import { Field } from '@base-ui/react/field';
import { useRef, useState } from 'react';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { useTranslations } from '../../lib/i18n';
import { isValidAuthPassword, isValidRegistrationPassword } from './auth-credential-validation';
import type { AuthMode } from './auth-form';
import { getAuthFieldErrorKey } from './auth-field-error-key';
import { AuthFieldFeedback } from './auth-field-feedback';

export function AuthPasswordField({
  mode,
  value,
  onValueChange,
  disabled,
}: {
  mode: AuthMode;
  value: string;
  onValueChange: (value: string) => void;
  disabled?: boolean;
}) {
  const t = useTranslations('auth');
  const p = useTranslations('authPage');
  const actions = useRef<Field.Root.Actions | null>(null);
  const errorMessage = t(getAuthFieldErrorKey('password', mode, value));
  const [visible, setVisible] = useState(false);
  return (
    <Field.Root
      actionsRef={actions}
      name="password"
      disabled={disabled}
      className="grid gap-1.5"
      validate={(password) =>
        (
          mode === 'register'
            ? isValidRegistrationPassword(password)
            : isValidAuthPassword(password)
        )
          ? null
          : errorMessage
      }
    >
      <div className="flex items-center justify-between gap-2">
        <Field.Label className="text-[13.5px] font-medium text-foreground">
          {t('password')}
        </Field.Label>
        {mode === 'register' && (
          <span className="text-[12px] text-outline">{p('passwordHint')}</span>
        )}
      </div>
      <div className="relative">
        <Input
          type={visible ? 'text' : 'password'}
          autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
          onBlur={() => actions.current?.validate()}
          value={value}
          onValueChange={onValueChange}
          required
          placeholder={t('passwordPlaceholder')}
          className="h-12 w-full rounded-xl border-transparent bg-surface-low ps-4 pe-11 text-[15px] text-foreground shadow-none placeholder:text-outline focus-visible:border-transparent focus-visible:bg-card focus-visible:ring-2 focus-visible:ring-brand-secondary/30 data-invalid:border-destructive data-invalid:bg-destructive/10 data-invalid:focus-visible:outline-destructive"
        />
        <Button
          variant="ghost"
          size="icon"
          className="absolute top-1 end-1 size-10 min-h-10 rounded-lg text-outline hover:bg-transparent hover:text-foreground [&_svg]:size-5"
          aria-label={visible ? t('hidePassword') : t('showPassword')}
          aria-pressed={visible}
          disabled={disabled}
          onClick={() => setVisible(!visible)}
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
            <circle cx="12" cy="12" r="3" />
            {visible && <path d="m3 3 18 18" />}
          </svg>
        </Button>
      </div>
      <AuthFieldFeedback message={errorMessage} />
    </Field.Root>
  );
}
