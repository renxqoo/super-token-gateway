'use client';

import { LocalTime } from '../../../components/ui/local-time';
import { formatMicroUsd } from '../../../lib/credits';
import { useLocale, useTranslations } from '../../../lib/i18n';
import { isRecord } from '../../../lib/validation';
import { TeamCredit } from './team-ui';
import {
  formatRecordedTokenUsage,
  isTeamUsageMetrics,
  type TeamUsageWithRecording,
} from './team-usage-buckets';

export type SeriesBucket = TeamUsageWithRecording & {
  start_timestamp: string;
  end_timestamp: string;
};

function isSeriesBucket(value: unknown): value is SeriesBucket {
  return (
    isRecord(value) &&
    typeof value.start_timestamp === 'string' &&
    typeof value.end_timestamp === 'string' &&
    isTeamUsageMetrics(value)
  );
}

export function TeamTrendTooltip({
  active,
  payload,
  recordsLabel,
}: {
  active?: boolean;
  payload?: readonly { payload?: unknown }[];
  recordsLabel: string;
}) {
  const t = useTranslations('teams');
  const analyticsCore = useTranslations('analytics.core');
  const locale = useLocale();
  const datum = payload?.[0]?.payload;
  if (!active || !isRecord(datum) || !isSeriesBucket(datum.original)) return null;
  const { original } = datum;
  const startIso = typeof datum.startIso === 'string' ? datum.startIso : '';
  const endIso = typeof datum.endIso === 'string' ? datum.endIso : '';
  const count = new Intl.NumberFormat(locale);
  const { recording } = original;
  const tokens = formatRecordedTokenUsage(original, count);
  return (
    <div className="space-y-1.5 rounded-xl border bg-background p-3 text-xs shadow-sm">
      {startIso && endIso && (
        <p className="font-medium text-foreground tabular-nums">
          <LocalTime timestamp={startIso} precision="minute" />
          <span aria-hidden="true"> – </span>
          <LocalTime timestamp={endIso} precision="minute" />
        </p>
      )}
      <dl className="space-y-1 tabular-nums">
        <div className="flex items-center justify-between gap-4">
          <dt className="text-muted-foreground">
            {recording ? t('memberActivity.recordedCharge') : t('charged')}
          </dt>
          <dd className="font-semibold text-emerald-700 dark:text-emerald-400">
            {recording?.charge === false ? (
              '-'
            ) : (
              <>
                <TeamCredit value={original.charged_quota} />{' '}
                <span className="font-normal text-muted-foreground">
                  (
                  {analyticsCore('usdEquivalent', {
                    amount: formatMicroUsd(original.charged_quota, locale),
                  })}
                  )
                </span>
              </>
            )}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-4">
          <dt className="text-muted-foreground">
            {recording ? t('memberActivity.recordedTokens') : t('totalTokens')}
          </dt>
          <dd className="font-semibold text-foreground">{tokens.total}</dd>
        </div>
        <div className="flex items-center justify-between gap-4">
          <dt className="flex items-center gap-1.5 text-muted-foreground">
            <span className="size-2 rounded-full bg-[var(--preview-blue)]" aria-hidden="true" />
            {t('inputTokens')}
          </dt>
          <dd className="text-foreground">{tokens.input}</dd>
        </div>
        <div className="flex items-center justify-between gap-4">
          <dt className="flex items-center gap-1.5 text-muted-foreground">
            <span className="size-2 rounded-full bg-[var(--preview-purple)]" aria-hidden="true" />
            {t('outputTokens')}
          </dt>
          <dd className="text-foreground">{tokens.output}</dd>
        </div>
        <div className="flex items-center justify-between gap-4">
          <dt className="text-muted-foreground">{recordsLabel}</dt>
          <dd className="text-foreground">{count.format(BigInt(original.record_count))}</dd>
        </div>
      </dl>
    </div>
  );
}
