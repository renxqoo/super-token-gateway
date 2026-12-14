import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import { cn } from '../../../lib/cn';
import { formatMicroCredits, parseCreditInput, walletCreditsPerUsd } from '../../../lib/credits';
import { useLocale, useTranslations } from '../../../lib/i18n';
import { calculateBudgetUsagePercent } from './core-key-list';
import { formatUsdPreview } from './key-form-helpers';

export type KeyBudgetIssue = 'budgetCharacters' | 'budgetInvalid' | null;

function spentBarTone(belowSpent: boolean, percent: number | null) {
  if (belowSpent || (percent !== null && percent >= 95)) return 'bg-rose-500';
  if (percent !== null && percent >= 75) return 'bg-amber-500';
  return 'bg-emerald-500';
}

function BudgetSpentMeter({ spentMicro, budget }: { spentMicro: string; budget: string }) {
  const t = useTranslations('console.keyPage');
  const locale = useLocale();
  const budgetMicro = parseCreditInput(budget);
  const spent = BigInt(spentMicro);
  const budgetVal = budgetMicro ? BigInt(budgetMicro) : null;
  const belowSpent = budgetVal !== null && budgetVal < spent;
  const percent = calculateBudgetUsagePercent(spentMicro, budgetMicro);
  const barTone = spentBarTone(belowSpent, percent);
  const remaining = budgetVal !== null && !belowSpent ? (budgetVal - spent).toString() : null;
  let rightLabel = '-';
  if (belowSpent) rightLabel = t('budgetBelowSpent');
  else if (remaining !== null)
    rightLabel = t('budgetRemaining', { amount: formatMicroCredits(remaining, locale) });
  return (
    <div className="mt-1 flex items-center gap-3 text-xs text-muted-foreground">
      <span className="shrink-0 tabular-nums">
        {t('budgetSpent', { amount: formatMicroCredits(spentMicro, locale) })}
      </span>
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-secondary">
        <div
          className={cn('h-full rounded-full transition-all', barTone)}
          style={{ width: `${belowSpent ? 100 : (percent ?? 0)}%` }}
        />
      </div>
      <span
        className={cn(
          'shrink-0 font-medium tabular-nums',
          belowSpent ? 'text-rose-700' : 'text-emerald-700',
        )}
      >
        {rightLabel}
      </span>
    </div>
  );
}

export function CoreKeyBudgetField({
  mode,
  budget,
  issue,
  disabled,
  spentMicro,
  onModeChange,
  onChange,
  onIssueChange,
}: {
  mode: 'unlimited' | 'capped';
  budget: string;
  issue: KeyBudgetIssue;
  disabled: boolean;
  spentMicro?: string;
  onModeChange: (mode: 'unlimited' | 'capped') => void;
  onChange: (value: string) => void;
  onIssueChange: (issue: KeyBudgetIssue) => void;
}) {
  const t = useTranslations('console.keyPage');
  const resource = useTranslations('console.resource');
  const creation = useTranslations('keyCreation');
  const locale = useLocale();
  const usdPreview = formatUsdPreview(budget, locale);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label
          className="text-[13px] font-semibold text-foreground"
          htmlFor={mode === 'capped' ? 'core-key-budget' : undefined}
        >
          {t('liveBudgetLabel')}
        </label>
        <div className="inline-flex rounded-full bg-surface-container p-0.5" role="group">
          <button
            type="button"
            disabled={disabled}
            aria-pressed={mode === 'unlimited'}
            onClick={() => onModeChange('unlimited')}
            className={cn(
              'rounded-full px-3 py-1 text-xs transition-all',
              mode === 'unlimited'
                ? 'bg-card font-semibold text-foreground shadow-xs'
                : 'font-medium text-on-surface-variant hover:text-foreground',
            )}
          >
            {t('unlimitedBudget')}
          </button>
          <button
            type="button"
            disabled={disabled}
            aria-pressed={mode === 'capped'}
            onClick={() => onModeChange('capped')}
            className={cn(
              'rounded-full px-3 py-1 text-xs transition-all',
              mode === 'capped'
                ? 'bg-card font-semibold text-foreground shadow-xs'
                : 'font-medium text-on-surface-variant hover:text-foreground',
            )}
          >
            {t('budgetCapped')}
          </button>
        </div>
      </div>

      {mode === 'capped' && (
        <div className="flex flex-col gap-2">
          <div className="relative flex items-center">
            <Input
              id="core-key-budget"
              className="font-mono-tabular h-11 w-full rounded-xl border-0 bg-surface-low ps-3.5 pe-28 text-[14px] font-medium text-foreground shadow-none focus-visible:ring-2 focus-visible:ring-brand-secondary/20"
              value={budget}
              onChange={(event) => {
                const raw = event.target.value;
                if (!/^(?:0|[1-9]\d{0,11})?(?:\.\d{0,4})?$/.test(raw)) {
                  event.target.value = budget;
                  onIssueChange('budgetCharacters');
                  return;
                }
                onChange(raw);
                onIssueChange(null);
              }}
              onBlur={() => {
                if (budget !== '' && !parseCreditInput(budget)) onIssueChange('budgetInvalid');
              }}
              disabled={disabled}
              inputMode="decimal"
              aria-invalid={issue !== null}
              aria-describedby={issue ? 'core-key-budget-error' : undefined}
            />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute end-3.5 flex items-center gap-1.5 text-[12.5px] font-medium text-on-surface-variant tabular-nums"
            >
              <span>{resource('credits')}</span>
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {[1, 5, 10, 50, 100].map((usd) => {
              const value = String(usd * walletCreditsPerUsd);
              return (
                <Button
                  key={usd}
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={disabled}
                  aria-pressed={budget === value}
                  className="h-8 min-h-8 min-w-12 flex-1 rounded-lg px-2 text-xs tabular-nums aria-pressed:bg-inverse-surface aria-pressed:text-surface-lowest"
                  onClick={() => {
                    onChange(value);
                    onIssueChange(null);
                  }}
                >
                  <bdi dir="ltr">${usd}</bdi>
                </Button>
              );
            })}
          </div>
          {usdPreview && (
            <p className="text-xs text-on-surface-variant">
              ≈ <span className="font-mono-tabular font-medium text-foreground">{usdPreview}</span>{' '}
              USD
            </p>
          )}
          {spentMicro !== undefined && <BudgetSpentMeter spentMicro={spentMicro} budget={budget} />}
          {issue && (
            <p
              id="core-key-budget-error"
              role="alert"
              className="text-xs font-medium text-rose-700"
            >
              {creation(issue)}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
