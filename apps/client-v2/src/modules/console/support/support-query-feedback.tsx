'use client';

import { RefreshButton } from '../../../components/ui/refresh-button';
import { Spinner } from '../../../components/ui/spinner';
import { useTranslations } from '../../../lib/i18n';

export function SupportQueryFeedback({ fetching, paused }: { fetching: boolean; paused: boolean }) {
  const t = useTranslations('support');
  if (paused)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t('errors.unavailable')}
      </p>
    );
  return fetching ? <Spinner aria-label={t('refresh')} /> : null;
}

export function SupportAccessRefresh({
  query,
}: {
  query: { isFetching: boolean; isPaused: boolean; refresh: () => unknown };
}) {
  const t = useTranslations('support');
  return (
    <div className="space-y-3">
      <RefreshButton
        variant="outline"
        pending={query.isFetching}
        onClick={() => {
          query.refresh();
        }}
      >
        {t('refresh')}
      </RefreshButton>
      <SupportQueryFeedback fetching={false} paused={query.isPaused} />
    </div>
  );
}
