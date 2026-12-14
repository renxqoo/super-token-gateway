'use client';

import { useState } from 'react';
import { TablePagination } from '../../../components/data-table/table-pagination';
import { RefreshButton } from '../../../components/ui/refresh-button';
import { Card } from '../../../components/ui/card';
import { useTranslations } from '../../../lib/i18n';
import { ConsolePageHeading, ConsoleResourceError } from '../index';
import { LedgerTable } from './ledger-table';
import { useLedgerQuery, type LedgerInitial } from './ledger-query';
import { Spinner } from '../../../components/ui/spinner';

export interface LedgerPageProps {
  initial: LedgerInitial;
}

export function LedgerPage({ initial }: LedgerPageProps) {
  const t = useTranslations('billing.live');
  const [input, setInput] = useState(
    initial.result.ok
      ? { page: initial.result.data.page, size: initial.result.data.size }
      : { page: 1, size: 20 },
  );
  const { data, error, isFetching: pending, refresh } = useLedgerQuery(input, initial);
  function changePage(page: number) {
    setInput({ ...input, page });
  }
  return (
    <div className="space-y-6" aria-busy={pending}>
      <ConsolePageHeading title={t('ledgerTitle')}>
        <RefreshButton variant="outline" pending={pending} onClick={() => void refresh()}>
          {t('refresh')}
        </RefreshButton>
      </ConsolePageHeading>
      {data && (
        <Card className="ambient-card overflow-hidden rounded-[24px] border-0">
          <LedgerTable items={data.items} />
          <TablePagination
            page={data.page}
            size={data.size}
            total={data.total}
            maxPage={1000000}
            disabled={pending}
            onPageChange={changePage}
          />
        </Card>
      )}
      {!data && !error && pending && (
        <div className="flex justify-center p-8">
          <Spinner aria-label={t('loading')} />
        </div>
      )}
      {error && <ConsoleResourceError error={error} onRetry={() => void refresh()} />}
    </div>
  );
}
