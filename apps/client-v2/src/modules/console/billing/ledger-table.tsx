import { useTranslations } from '../../../lib/i18n';
import { ConsoleReport } from '../index';
import type { WalletLedgerEntry } from './wallet-contract';

export function LedgerTable({
  items,
  tools = false,
}: {
  items: readonly WalletLedgerEntry[];
  tools?: boolean;
}) {
  const t = useTranslations('billing.live');
  const events = ['credit', 'reserve', 'settle', 'release'] as const;
  return (
    <ConsoleReport
      title={t('ledgerTitle')}
      emptyLabel={t('empty')}
      file={tools ? 'oneaster_ledger.csv' : undefined}
      facet={{
        key: 'event',
        label: t('event'),
        values: events.map((event) => t(`events.${event}`)),
      }}
      columns={[
        { key: 'id', label: t('id') },
        { key: 'createdAt', label: t('date'), format: 'time' },
        { key: 'event', label: t('event') },
        { key: 'balanceDeltaMicro', label: t('balanceDelta'), format: 'credits' },
        { key: 'reservedDeltaMicro', label: t('reservedDelta'), format: 'credits' },
        { key: 'requestId', label: t('requestId') },
        { key: 'reference', label: t('reference') },
      ]}
      rows={items.map((item) => ({ ...item, event: t(`events.${item.event}`) }))}
    />
  );
}
