'use client';

import { useId, type ChangeEvent, type ReactNode, type Ref } from 'react';
import { Check } from 'lucide-react';
import { Input } from '../../../components/ui/input';
import { cn } from '../../../lib/cn';
import { walletCreditsPerUsd } from '../../../lib/credits';
import { useLocale, useTranslations } from '../../../lib/i18n';
import { formatPaymentAmount } from './payment-values';
import { topupPresetAmounts, type TopupAmountError } from './topup-amount-validation';
import { TopupAmountErrorText } from './topup-amount-error';

export function PresetRow({
  cents,
  disabled,
  onSelect,
}: {
  cents: string | null;
  disabled: boolean;
  onSelect: (preset: string) => void;
}) {
  const locale = useLocale();
  const t = useTranslations('payments');
  const id = useId();
  const format = new Intl.NumberFormat(locale);
  return (
    <div
      role="group"
      aria-label={t('presets')}
      className="mt-5 grid grid-cols-2 gap-2.5 @min-[26rem]/amount:grid-cols-3 @min-[35rem]/amount:gap-3"
    >
      {topupPresetAmounts.map((preset) => {
        const selected = cents === `${preset}00`;
        return (
          <button
            key={preset}
            aria-label={`$${preset}`}
            aria-describedby={id + preset}
            type="button"
            disabled={disabled}
            aria-pressed={selected}
            onClick={() => onSelect(preset)}
            className={cn(
              'relative flex min-h-21 min-w-0 flex-col items-start justify-center gap-1 rounded-xl border p-3 text-start transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-60 @min-[32rem]/amount:min-h-26 @min-[32rem]/amount:p-4',
              selected
                ? 'border-brand-secondary bg-brand-secondary/5 ring-1 ring-brand-secondary'
                : 'border-border bg-card hover:border-brand-secondary/60 hover:bg-surface-low',
            )}
          >
            {selected && (
              <span className="absolute end-2.5 top-2.5 grid size-4 place-items-center rounded-full bg-brand-secondary text-white dark:text-canvas">
                <Check aria-hidden className="size-3 stroke-[3]" />
              </span>
            )}
            <span
              id={id + preset}
              className="flex max-w-full flex-wrap items-baseline gap-x-1.5 pe-3"
            >
              <bdi className="text-lg leading-tight font-semibold tracking-tight tabular-nums @min-[32rem]/amount:text-2xl">
                {format.format(Number(preset) * walletCreditsPerUsd)}
              </bdi>{' '}
              <span className="text-xs text-on-surface-variant">{t('credits')}</span>
            </span>
            <bdi className="text-[13px] font-medium text-on-surface-variant tabular-nums">
              {formatPaymentAmount(`${preset}00`, locale, 'usd')}
            </bdi>
          </button>
        );
      })}
    </div>
  );
}

export function AmountInput({
  id,
  value,
  disabled,
  invalid,
  amountError,
  previewStatus,
  inputRef,
  onChange,
  onFocus,
  onBlur,
}: {
  id: string;
  value: string;
  disabled: boolean;
  invalid: boolean;
  amountError: TopupAmountError | null;
  previewStatus: ReactNode;
  inputRef: Ref<HTMLInputElement>;
  onChange: (event: ChangeEvent<HTMLInputElement>) => void;
  onFocus: () => void;
  onBlur: () => void;
}) {
  const t = useTranslations('payments');
  const feedbackId = amountError ? `${id}-error` : undefined;
  return (
    <>
      <p className="mt-3 text-xs leading-5 text-on-surface-variant">{t('presetCreditBasis')}</p>
      <div className="mt-5 border-t border-border pt-5">
        <label htmlFor={id} className="block text-sm font-medium text-foreground">
          {t('customAmount')}
        </label>
        <div className="relative mt-2">
          <span
            aria-hidden="true"
            className="pointer-events-none absolute left-4 top-3 text-base text-on-surface-variant"
          >
            $
          </span>
          <Input
            ref={inputRef}
            id={id}
            aria-label={t('amount')}
            value={value}
            onChange={onChange}
            onFocus={(event) => {
              event.currentTarget.select();
              onFocus();
            }}
            onBlur={onBlur}
            inputMode="decimal"
            dir="ltr"
            maxLength={64}
            disabled={disabled}
            aria-invalid={invalid}
            aria-describedby={feedbackId}
            className="h-12 w-full rounded-xl border-border bg-canvas ps-8 pe-16 text-base font-semibold text-foreground tabular-nums shadow-none focus-visible:ring-2 focus-visible:ring-brand-secondary/30"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute right-4 top-4 text-xs font-medium text-on-surface-variant"
          >
            USD
          </span>
          {amountError ? (
            <p id={feedbackId} role="alert" className="mt-2 text-xs text-destructive">
              <TopupAmountErrorText error={amountError} />
            </p>
          ) : (
            <div className="mt-2 text-xs empty:hidden">{previewStatus}</div>
          )}
        </div>
      </div>
    </>
  );
}
