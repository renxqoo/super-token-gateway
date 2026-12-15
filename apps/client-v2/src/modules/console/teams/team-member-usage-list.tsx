'use client';

import { useState } from 'react';
import { Card } from '../../../components/ui/card';
import { useTranslations } from '../../../lib/i18n';
import {
  computePresetRange,
  ReconciliationDateControls,
  type DateRangeSelection,
  type ReconciliationDatePreset,
} from '../index';
import { TeamMemberRequestTable } from './team-member-request-table';
import { useTeamQuery } from './team-query';
import { TeamPagination, TeamReadState, TeamStatusMessage } from './team-ui';
import { rangeToUsageTimestamps } from './team-usage-buckets';

export function TeamMemberUsageList({ teamId, now }: { teamId: string; now: number }) {
  const t = useTranslations('teams');
  const usage = useTranslations('analytics.usage');
  const [preset, setPreset] = useState<ReconciliationDatePreset>('30d');
  const [range, setRange] = useState(() =>
    computePresetRange('30d', 'local', now > 0 ? now * 1000 : Date.now()),
  );
  const [page, setPage] = useState(1);
  const query = useTeamQuery('memberRequests', {
    teamId,
    ...rangeToUsageTimestamps(range),
    page,
    size: 20,
  });
  const data = query.error ? undefined : query.data;

  function selectRange(next: DateRangeSelection) {
    setRange(next);
    setPage(1);
  }

  let content;
  if (!data) {
    content = (
      <TeamReadState
        error={query.error}
        pending={query.isFetching}
        onRefresh={() => void query.refresh()}
      />
    );
  } else if (data.items.length === 0) {
    content = (
      <TeamStatusMessage>
        {t(data.page === 1 && !data.has_more ? 'noUsage' : 'empty')}
      </TeamStatusMessage>
    );
  } else {
    content = (
      <Card className="min-w-0 overflow-hidden">
        <TeamMemberRequestTable requests={data.items} />
      </Card>
    );
  }

  return (
    <section className="min-w-0 space-y-3" aria-label={usage('requests')}>
      <Card className="space-y-3 p-4 sm:p-5">
        <h2 className="text-base font-semibold">{usage('requests')}</h2>
        <ReconciliationDateControls
          preset={preset}
          range={range}
          onPresetChange={(nextPreset, nextRange) => {
            setPreset(nextPreset);
            selectRange(nextRange);
          }}
          onRangeChange={selectRange}
        />
      </Card>
      {content}
      <TeamPagination page={page} hasMore={data?.has_more ?? false} onChange={setPage} />
    </section>
  );
}
