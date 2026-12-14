import { financeApi } from '@/api'
import { statusOptions } from '@/lib/status'
import { PageLayout } from '@/components/page/page-layout'
import { ResourceTable, type FilterField } from '@/components/resource-table'
import { FinanceExportButton } from '@/features/shared/finance-export-button'
import { ledgerEntryColumns, ledgerEntryId } from './entry-columns'

const filters: FilterField[] = [
  { key: 'side', label: '账务方', options: statusOptions('side') },
  {
    key: 'kind',
    label: '类型',
    options: statusOptions('ledgerEntryKind'),
  },
  { key: 'journal_id', label: '凭证 ID' },
  { key: 'entity_id', label: '业务对象 ID' },
  { key: 'request_id', label: '请求 ID' },
  { key: 'from', label: '开始时间', type: 'datetime' },
  { key: 'to', label: '结束时间', type: 'datetime' },
]

export function LedgerEntriesPage() {
  return (
    <PageLayout
      title='账本分录'
      description='按凭证查看客户侧和上游侧的复式记账分录，支持按筛选条件导出全量 CSV。'
    >
      <ResourceTable
        resource='ledger-entries'
        fetchPage={financeApi.listLedgerEntries}
        columns={ledgerEntryColumns}
        filters={filters}
        toolbarActions={(_rows, activeFilters) => (
          <FinanceExportButton
            type='ledger_entries'
            filenamePrefix='ledger-entries'
            filters={activeFilters}
          />
        )}
        getRowId={ledgerEntryId}
      />
    </PageLayout>
  )
}
