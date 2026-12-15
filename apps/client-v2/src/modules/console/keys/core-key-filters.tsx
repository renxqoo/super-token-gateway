import { RefreshCw, Search } from 'lucide-react';
import { Icon } from '../../../components/ui/icon';
import { Input } from '../../../components/ui/input';
import { cn } from '../../../lib/cn';
import { useLocale, useTranslations } from '../../../lib/i18n';
import { useConsolePageMessages, formatConsoleTemplate } from '../index';

import type { CoreKeyStatus } from './core-keys-contract';
export type KeyStatusFilter = 'all' | CoreKeyStatus;

export type KeyStatusCounts = Record<KeyStatusFilter, number>;
export function CoreKeyFilters({
  search,
  total,
  statusFilter,
  counts,
  pending,
  onChange,
  onStatusFilterChange,
  onApply,
  onClear,
  onRefresh,
}: {
  search: string;
  total?: string;
  statusFilter: KeyStatusFilter;
  counts: KeyStatusCounts;
  pending: boolean;
  onChange: (value: string) => void;
  onStatusFilterChange: (next: KeyStatusFilter) => void;
  onApply: () => void;
  onClear: () => void;
  onRefresh: () => void;
}) {
  const t = useTranslations('console.keyPage');
  const locale = useLocale();
  const copy = useConsolePageMessages().keys;
  const formattedTotal =
    total !== undefined ? new Intl.NumberFormat(locale).format(BigInt(total)) : null;

  const pills: KeyStatusFilter[] = ['all', 'active', 'disabled', 'expired', 'exhausted', 'revoked'];
  const format = new Intl.NumberFormat(locale);
  return (
    <form
      className="flex flex-wrap items-center gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        onApply();
      }}
    >
      <div className="relative min-w-0 flex-1 sm:max-w-[320px]">
        <button
          type="submit"
          disabled={pending}
          aria-label={t('applyFilters')}
          className="absolute inset-y-0 start-1.5 my-auto inline-flex size-7 items-center justify-center rounded-full text-on-surface-variant transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        >
          <Search className="size-4" aria-hidden="true" />
        </button>
        <Input
          type="search"
          className={cn(
            'h-10 w-full rounded-xl border-border bg-card ps-9 text-[13px] text-foreground shadow-[0_2px_12px_rgba(15,23,42,0.04)] placeholder:text-outline focus-visible:ring-2 focus-visible:ring-brand-secondary/20 dark:shadow-none dark:ring-1 dark:ring-border [&::-webkit-search-cancel-button]:hidden',
            search.length > 0 ? 'pe-8' : 'pe-4',
          )}
          aria-label={t('search')}
          placeholder={t('search')}
          value={search}
          onChange={(event) => onChange(event.target.value)}
        />
        {search.length > 0 && (
          <button
            type="button"
            aria-label={t('clearSearch')}
            onClick={onClear}
            className="absolute inset-y-0 end-2 my-auto inline-flex size-6 items-center justify-center rounded-full text-on-surface-variant hover:bg-surface-low hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <Icon name="x" className="[&_svg]:size-3.5" />
          </button>
        )}
      </div>

      {(counts.all > 0 || statusFilter !== 'all') && (
        <div
          role="group"
          aria-label={t('filter')}
          className="order-last flex w-full flex-wrap items-center gap-1"
        >
          <span className="me-2 text-xs font-medium text-on-surface-variant">
            {copy.pageStatus}
          </span>
          {pills.map((pill) => {
            const active = statusFilter === pill;
            return (
              <button
                key={pill}
                type="button"
                aria-pressed={active}
                onClick={() => onStatusFilterChange(pill)}
                className={cn(
                  'min-h-9 rounded-lg px-2.5 py-1 text-[13px] transition-colors',
                  active
                    ? 'bg-brand-secondary/10 font-semibold text-brand-secondary'
                    : 'font-medium text-on-surface-variant hover:text-foreground',
                )}
              >
                {pill === 'all' ? t('all') : t(pill)}{' '}
                <span className="ms-1 tabular-nums">({format.format(counts[pill])})</span>
              </button>
            );
          })}
        </div>
      )}

      <div className="ms-auto flex shrink-0 items-center gap-2.5">
        {formattedTotal !== null && (
          <span className="font-mono-tabular text-xs text-on-surface-variant">
            {formatConsoleTemplate(copy.keysCount, { count: formattedTotal })}
          </span>
        )}
        <button
          type="button"
          disabled={pending}
          onClick={onRefresh}
          aria-label={t('refresh')}
          title={t('refresh')}
          className="inline-flex size-10 items-center justify-center rounded-xl border border-border bg-card text-on-surface-variant shadow-[0_2px_10px_rgba(15,23,42,0.04)] transition-colors hover:text-foreground dark:shadow-none dark:ring-1 dark:ring-border"
        >
          <RefreshCw className={cn('size-4', pending && 'animate-spin')} aria-hidden="true" />
        </button>
      </div>
    </form>
  );
}
