import { Input } from '../../../components/ui/input';
import { LocalTime } from '../../../components/ui/local-time';
import { cn } from '../../../lib/cn';
import { useTranslations } from '../../../lib/i18n';
import { useConsolePageMessages } from '../index';
import { resolveExpiryIso, type ExpiryPreset } from './key-form-helpers';

export function CoreKeyExpiryField({
  preset,
  customValue,
  existingIso,
  disabled,
  errorMessage,
  allowPast = false,
  label,
  onPresetChange,
  onCustomChange,
}: {
  preset: ExpiryPreset;
  customValue: string;
  existingIso: string | null;
  disabled: boolean;
  errorMessage: string | null;
  allowPast?: boolean;
  label?: string;
  onPresetChange: (preset: ExpiryPreset) => void;
  onCustomChange: (value: string) => void;
}) {
  const t = useTranslations('console.keyPage');
  const keysCopy = useConsolePageMessages().keys;
  const presets: { id: ExpiryPreset; label: string }[] = [
    ...(existingIso ? [{ id: 'keep' as const, label: t('expiryKeep') }] : []),
    { id: 'never', label: keysCopy.never },
    { id: '30d', label: t('expiryDays', { days: 30 }) },
    { id: '90d', label: t('expiryDays', { days: 90 }) },
    { id: '365d', label: t('expiryOneYear') },
    { id: 'custom', label: t('expiryCustom') },
  ];
  const resolved = resolveExpiryIso({
    preset,
    customLocal: customValue,
    existingIso,
    allowPast,
  });
  let preview: React.ReactNode = null;
  if (resolved === undefined) preview = allowPast ? null : <>{t('expiryHelp')}</>;
  else if (resolved !== null) preview = <LocalTime timestamp={resolved} />;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label
          className="text-[13px] font-semibold text-foreground"
          htmlFor={preset === 'custom' ? 'core-key-expiry' : undefined}
        >
          {label ?? t('expiryLabel')}
        </label>
        {preview && <span className="text-xs text-on-surface-variant tabular-nums">{preview}</span>}
      </div>
      <div
        className={cn(
          'grid gap-2',
          existingIso ? 'grid-cols-3 sm:grid-cols-6' : 'grid-cols-3 sm:grid-cols-5',
        )}
      >
        {presets.map((item) => (
          <button
            key={item.id}
            type="button"
            disabled={disabled}
            aria-pressed={preset === item.id}
            onClick={() => onPresetChange(item.id)}
            className={cn(
              'rounded-full py-2 text-[12.5px] whitespace-nowrap transition-colors',
              preset === item.id
                ? 'bg-inverse-surface font-semibold text-surface-lowest'
                : 'bg-surface-low font-medium text-on-surface-variant hover:bg-surface-container hover:text-foreground',
            )}
          >
            {item.label}
          </button>
        ))}
      </div>
      {preset === 'custom' && (
        <Input
          id="core-key-expiry"
          className="h-11 w-full rounded-xl border-0 bg-surface-low px-3.5 text-[13.5px] shadow-none focus-visible:ring-2 focus-visible:ring-brand-secondary/20"
          type="datetime-local"
          value={customValue}
          onChange={(event) => onCustomChange(event.target.value)}
          disabled={disabled}
          aria-invalid={errorMessage !== null}
          aria-describedby={errorMessage ? 'core-key-expiry-error' : undefined}
        />
      )}
      {errorMessage && (
        <p id="core-key-expiry-error" role="alert" className="text-xs font-medium text-rose-700">
          {errorMessage}
        </p>
      )}
    </div>
  );
}
