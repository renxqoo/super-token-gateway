import { Ban, PauseCircle, Pencil, PlayCircle } from 'lucide-react';
import { useTranslations } from '../../../lib/i18n';
import { LocalTime } from '../../../components/ui/local-time';
import { Button } from '../../../components/ui/button';
import { Table } from '../../../components/ui/table';
import { cn } from '../../../lib/cn';
import { CreditAmount } from '../index';
import type { CoreKey, CoreKeyStatus } from './core-keys-contract';
import { KeyActivity } from './key-activity';
import { CoreKeyModels } from './core-key-models';

export function calculateBudgetUsagePercent(
  spentMicro: string,
  budgetMicro: string | null,
): number | null {
  if (budgetMicro === null) return null;
  const budget = BigInt(budgetMicro);
  if (budget <= 0n) return 100;
  const spent = BigInt(spentMicro);
  if (spent <= 0n) return 0;
  const ratio = (spent * 100n) / budget;
  return ratio >= 100n ? 100 : Number(ratio);
}

const STATUS_BADGE_STYLES: Record<CoreKeyStatus, { pill: string; dot: string }> = {
  active: {
    pill: 'bg-secondary-container/60 text-on-secondary-container',
    dot: 'bg-brand-secondary',
  },
  disabled: {
    pill: 'bg-surface-container text-on-surface-variant',
    dot: 'bg-outline',
  },
  expired: {
    pill: 'bg-amber-50 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300',
    dot: 'bg-amber-500',
  },
  exhausted: {
    pill: 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300',
    dot: 'bg-rose-500',
  },
  revoked: {
    pill: 'bg-surface-container text-on-surface-variant',
    dot: 'bg-rose-500/70',
  },
};

function budgetBarTone(status: CoreKeyStatus, percent: number | null) {
  if (status === 'exhausted' || (percent !== null && percent >= 95)) return 'bg-rose-500';
  if (percent !== null && percent >= 75) return 'bg-tertiary-container dark:bg-warning';
  return 'bg-brand-secondary';
}

function KeyBudgetCell({ apiKey }: { apiKey: CoreKey }) {
  const t = useTranslations('console.keyPage');
  const percent = calculateBudgetUsagePercent(apiKey.spentMicro, apiKey.budgetMicro);
  const hasSpend = BigInt(apiKey.spentMicro) > 0n;
  const barTone = budgetBarTone(apiKey.status, percent);
  return (
    <div className="w-40">
      <div className="font-mono-tabular mb-1.5 flex flex-wrap items-baseline gap-x-1 text-xs">
        <span className="font-medium text-foreground">
          <CreditAmount micro={apiKey.spentMicro} />
        </span>
        {apiKey.budgetMicro === null ? (
          <>
            <span aria-hidden="true" className="text-on-surface-variant">
              /
            </span>
            <span className="text-on-surface-variant">{t('unlimitedBudget')}</span>
          </>
        ) : (
          <span className="text-on-surface-variant">
            / <CreditAmount micro={apiKey.budgetMicro} />
          </span>
        )}
      </div>
      {percent !== null && (
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-container">
          <div
            className={cn('h-full rounded-full transition-all', barTone, hasSpend && 'min-w-1')}
            style={{ width: `${percent}%` }}
          />
        </div>
      )}
    </div>
  );
}

function KeyStatusBadge({ status }: { status: CoreKeyStatus }) {
  const t = useTranslations('console.keyPage');
  const tone = STATUS_BADGE_STYLES[status];
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11.5px] font-semibold whitespace-nowrap',
        tone.pill,
      )}
    >
      <span aria-hidden="true" className={cn('size-1.5 rounded-full', tone.dot)} />
      {t(status)}
    </span>
  );
}

function KeyRow({
  apiKey,
  pending,
  isToggling,
  onToggleEnabled,
  onEdit,
  onRevoke,
}: {
  apiKey: CoreKey;
  pending: boolean;
  isToggling: boolean;
  onToggleEnabled?: (key: CoreKey, enabled: boolean) => void;
  onEdit?: (key: CoreKey) => void;
  onRevoke: (key: CoreKey) => void;
}) {
  const t = useTranslations('console.keyPage');
  const canToggle = apiKey.status === 'active' || apiKey.status === 'disabled';
  const actionsDisabled = pending || isToggling || apiKey.status === 'revoked';
  const toggleDisabled = pending || isToggling || !canToggle || !onToggleEnabled;
  const toggleLabel = t(apiKey.enabled ? 'disableKey' : 'enableKey', { name: apiKey.name });
  return (
    <tr className="transition-colors last:[&_td]:border-0 hover:bg-surface/60">
      <td className="min-w-44 pe-3">
        <div className="text-[13.5px] leading-snug font-semibold text-foreground">
          <bdi className="block max-w-64 truncate" title={apiKey.name}>
            {apiKey.name}
          </bdi>
        </div>
        <div className="font-mono-tabular mt-0.5 text-xs text-outline" dir="ltr">
          {apiKey.maskedKey ?? '-'}
        </div>
      </td>
      <td className="px-3">
        <KeyBudgetCell apiKey={apiKey} />
      </td>
      <td className="px-3">
        <CoreKeyModels models={apiKey.models} />
      </td>
      <td className="px-3 text-[12.5px] whitespace-nowrap text-on-surface-variant">
        {apiKey.createdAt !== null ? <LocalTime timestamp={apiKey.createdAt} /> : '-'}
      </td>
      <td className="px-3 text-[12.5px] whitespace-nowrap">
        {apiKey.expiresAt === null ? (
          <span className="text-on-surface-variant">{t('noExpiry')}</span>
        ) : (
          <span
            className={cn(
              apiKey.status === 'expired'
                ? 'font-medium text-amber-800 dark:text-amber-300'
                : 'text-on-surface-variant',
            )}
          >
            <LocalTime timestamp={apiKey.expiresAt} />
          </span>
        )}
      </td>
      <td className="px-3">
        <KeyStatusBadge status={apiKey.status} />
      </td>
      <td className="ps-3 text-end">
        <div className="inline-flex items-center justify-end gap-1">
          <KeyActivity apiKey={apiKey} />
          {onEdit && (
            <Button
              variant="ghost"
              size="icon"
              className="size-8 min-h-8 rounded-lg text-on-surface-variant hover:bg-surface-low hover:text-foreground"
              disabled={actionsDisabled}
              aria-label={t('edit', { name: apiKey.name })}
              title={t('edit', { name: apiKey.name })}
              onClick={() => onEdit(apiKey)}
            >
              <Pencil className="size-4" aria-hidden="true" />
            </Button>
          )}
          <button
            type="button"
            role="switch"
            aria-checked={apiKey.enabled}
            aria-label={toggleLabel}
            title={toggleLabel}
            disabled={toggleDisabled}
            onClick={() => onToggleEnabled?.(apiKey, !apiKey.enabled)}
            className={cn(
              'inline-flex size-8 items-center justify-center rounded-lg text-on-surface-variant transition-colors disabled:opacity-40',
              apiKey.enabled
                ? 'hover:bg-surface-low hover:text-foreground'
                : 'hover:bg-secondary-container/40 hover:text-brand-secondary',
            )}
          >
            {apiKey.enabled ? (
              <PauseCircle className="size-4" aria-hidden="true" />
            ) : (
              <PlayCircle className="size-4" aria-hidden="true" />
            )}
          </button>
          <Button
            variant="ghost"
            size="icon"
            className="size-8 min-h-8 rounded-lg text-on-surface-variant hover:bg-destructive/10 hover:text-destructive"
            disabled={actionsDisabled}
            aria-label={t('revoke', { name: apiKey.name })}
            title={t('revoke', { name: apiKey.name })}
            onClick={() => onRevoke(apiKey)}
          >
            <Ban className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </td>
    </tr>
  );
}

export function CoreKeyList({
  items,
  pending,
  togglingIds,
  onToggleEnabled,
  onEdit,
  onRevoke,
}: {
  items: CoreKey[];
  pending: boolean;
  togglingIds?: ReadonlySet<string>;
  onToggleEnabled?: (key: CoreKey, enabled: boolean) => void;
  onEdit?: (key: CoreKey) => void;
  onRevoke: (key: CoreKey) => void;
}) {
  const t = useTranslations('console.keyPage');
  return (
    <Table
      aria-busy={pending}
      aria-label={t('title')}
      className="[&_thead_th]:bg-surface-low/70 [&_thead_th]:font-sans [&_thead_th]:text-xs [&_thead_th]:font-medium [&_thead_th]:tracking-normal [&_thead_th]:text-on-surface-variant [&_thead_th]:normal-case [&_td]:py-3.5"
    >
      <thead>
        <tr className="border-b border-surface-container">
          <th scope="col" className="pe-3 text-start">
            {t('credential')}
          </th>
          <th scope="col" className="px-3 text-start">
            {t('spend')}
          </th>
          <th scope="col" className="px-3 text-start">
            {t('models')}
          </th>
          <th scope="col" className="px-3 text-start">
            {t('created')}
          </th>
          <th scope="col" className="px-3 text-start">
            {t('expires')}
          </th>
          <th scope="col" className="px-3 text-start">
            {t('status')}
          </th>
          <th scope="col" className="ps-3 text-end">
            {t('actions')}
          </th>
        </tr>
      </thead>
      <tbody className="divide-y divide-surface-container">
        {items.length === 0 && (
          <tr>
            <td className="h-32 text-center text-muted-foreground" colSpan={7}>
              {t('empty')}
            </td>
          </tr>
        )}
        {items.map((apiKey) => (
          <KeyRow
            key={apiKey.id}
            apiKey={apiKey}
            pending={pending}
            isToggling={togglingIds?.has(apiKey.id) ?? false}
            onToggleEnabled={onToggleEnabled}
            onEdit={onEdit}
            onRevoke={onRevoke}
          />
        ))}
      </tbody>
    </Table>
  );
}
