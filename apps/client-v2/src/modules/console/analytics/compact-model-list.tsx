'use client';

import { useLocale, useTranslations } from '../../../lib/i18n';
import { Link } from '../../../lib/navigation';
import { CreditAmount } from '../index';
import { getConsoleHref, getUsageReportHref } from '../routes';
import type { UsageModelSummary, UsageTrend } from './core-analytics-contract';
import { canFilterDashboardModel } from './core-analytics-query';
import type { modelUsageShares } from './model-usage-shares';

export function CompactModelList({
  models,
  shares,
  formatPercent,
  range,
}: {
  models: UsageModelSummary[];
  shares: ReturnType<typeof modelUsageShares>;
  formatPercent: (share: number) => string;
  range: UsageTrend['range'];
}) {
  const t = useTranslations('analytics');
  const format = new Intl.NumberFormat(useLocale());
  const ranked = shares.useCharge
    ? models
    : models.toSorted((a, b) => Number(BigInt(b.tokens) - BigInt(a.tokens)));
  return (
    <ul className="max-h-64 space-y-2 overflow-y-auto">
      {ranked.slice(0, 5).map((item) => {
        const share = shares.percent(item);
        const content = (
          <>
            <div className="flex flex-wrap items-baseline justify-between gap-1.5">
              <bdi
                className="min-w-0 truncate text-[13px] font-semibold text-foreground group-hover:text-brand-secondary"
                title={item.model}
              >
                {item.model}
              </bdi>
              <span className="text-[13px] font-semibold text-brand-secondary tabular-nums">
                {formatPercent(share)}
              </span>
            </div>
            <div className="my-2 h-1.5 overflow-hidden rounded-full bg-surface-container">
              <div
                className="h-full rounded-full bg-brand-secondary"
                style={{ width: `${share}%` }}
              />
            </div>
            <div className="flex flex-wrap items-baseline justify-between gap-1 text-xs text-on-surface-variant tabular-nums">
              <span>
                {t('metrics.requests')} {format.format(BigInt(item.requests))} · {t('table.tokens')}{' '}
                {format.format(BigInt(item.tokens))}
              </span>
              <CreditAmount micro={item.chargeMicro} />
            </div>
          </>
        );
        const rowClass = 'block min-w-0 rounded-lg px-1.5 py-2';
        return (
          <li key={item.model}>
            {canFilterDashboardModel(item.model) ? (
              <Link
                href={getUsageReportHref(getConsoleHref('usage'), range, { model: item.model })}
                aria-label={item.model}
                className={`group ${rowClass} transition-colors hover:bg-surface-low`}
              >
                {content}
              </Link>
            ) : (
              <div className={rowClass}>{content}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
