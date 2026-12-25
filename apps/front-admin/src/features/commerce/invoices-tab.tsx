import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { invoicesApi } from '@/api'
import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { formatFiatCents } from '@gateway/console-ui/lib/money'
import { cn } from '@gateway/console-ui/lib/utils'
import { uuidSchema } from '@gateway/console-ui/lib/validation'
import { DataTableCard } from '@gateway/console-ui/page/data-table-card'
import { EmptyState } from '@gateway/console-ui/page/empty-state'
import { FilterToolbar } from '@gateway/console-ui/page/filter-toolbar'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import { Input } from '@gateway/console-ui/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import { Ban, Download } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminInvoiceRecord } from '@/api/invoices'
import { describeError } from '@/lib/api-error'
import { useCurrencies } from '@/hooks/use-currencies'
import { InvoiceVoidDialog } from './invoice-void-dialog'

function triggerCsvDownload(filename: string, csv: string) {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

export function InvoicesTab() {
  const { registry } = useCurrencies()
  const [orgFilter, setOrgFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | 'ISSUED' | 'VOID'>(
    'all'
  )
  const [voidTarget, setVoidTarget] = useState<AdminInvoiceRecord | null>(null)
  const [exporting, setExporting] = useState(false)

  const trimmedOrg = orgFilter.trim()
  const orgValid = !trimmedOrg || uuidSchema.safeParse(trimmedOrg).success

  const invoicesQuery = useQuery({
    queryKey: ['admin-invoices', trimmedOrg, statusFilter],
    enabled: orgValid,
    queryFn: () =>
      invoicesApi.listInvoices({
        limit: 100,
        ...(trimmedOrg ? { organization_id: trimmedOrg } : {}),
        ...(statusFilter !== 'all' ? { status: statusFilter } : {}),
      }),
  })

  async function handleExportCsv() {
    setExporting(true)
    try {
      const csv = await invoicesApi.exportInvoicesCsv({
        ...(orgValid && trimmedOrg ? { organization_id: trimmedOrg } : {}),
        ...(statusFilter !== 'all' ? { status: statusFilter } : {}),
      })
      triggerCsvDownload('admin-invoices.csv', csv)
      toast.success('全局发票 CSV 已导出')
    } catch (err) {
      toast.error(describeError(err).message)
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className='space-y-4'>
      <FilterToolbar
        rightSlot={
          <Button
            type='button'
            size='sm'
            variant='outline'
            disabled={exporting || !orgValid}
            onClick={() => void handleExportCsv()}
          >
            <Download className='size-3.5' />
            {exporting ? '导出中…' : '导出 CSV'}
          </Button>
        }
      >
        <Select
          value={statusFilter}
          onValueChange={(value) =>
            setStatusFilter(value as 'all' | 'ISSUED' | 'VOID')
          }
        >
          <SelectTrigger className='w-56' aria-label='发票状态筛选'>
            <SelectValue placeholder='全部状态 (ISSUED / VOID)' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='all'>全部状态 (ISSUED / VOID)</SelectItem>
            <SelectItem value='ISSUED'>已开具 (ISSUED)</SelectItem>
            <SelectItem value='VOID'>已作废 (VOID)</SelectItem>
          </SelectContent>
        </Select>

        <Input
          value={orgFilter}
          onChange={(event) => setOrgFilter(event.target.value)}
          placeholder='按组织 UUID 筛选…'
          aria-label='按组织 UUID 筛选'
          className='font-mono-tabular w-64 text-[12.5px]'
          spellCheck={false}
        />

        {!orgValid && (
          <span className='text-[12px] font-medium text-[var(--status-danger)]'>
            请输入完整有效的组织 UUID
          </span>
        )}
      </FilterToolbar>

      {!orgValid ? (
        <EmptyState
          title='组织 UUID 格式无效'
          description='请修正无效的组织 UUID 筛选条件后再查询发票记录。'
        />
      ) : (
        <QueryContent query={invoicesQuery}>
          {({ items }) => (
            <DataTableCard
              isEmpty={items.length === 0}
              emptyTitle='暂无匹配的发票记录'
              emptyDescription='当前筛选条件下未找到已开具或已作废的发票台账。'
              countLabel={`共 ${items.length} 条发票记录 · 防公式注入 CSV 导出`}
            >
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>发票号 / 订单 ID</TableHead>
                    <TableHead>组织</TableHead>
                    <TableHead className='text-right'>法币金额</TableHead>
                    <TableHead>状态</TableHead>
                    <TableHead>开具时间</TableHead>
                    <TableHead className='w-px text-right'>操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((invoice) => {
                    const isVoid = invoice.status === 'VOID'
                    const isSelected = voidTarget?.id === invoice.id
                    return (
                      <TableRow
                        key={invoice.id}
                        data-state={isSelected ? 'selected' : undefined}
                      >
                        <TableCell className='space-y-0.5'>
                          <div
                            className={cn(
                              'font-mono-tabular text-[12.5px] font-semibold',
                              isVoid
                                ? 'text-[var(--text-muted)]'
                                : 'text-[var(--text-primary)]'
                            )}
                          >
                            {invoice.invoice_number}
                          </div>
                          <div className='flex items-center gap-1 text-[11.5px] text-[var(--text-muted)]'>
                            <span className='shrink-0'>订单</span>
                            <CopyableText
                              value={invoice.payment_order_id}
                              className='text-[11.5px] text-[var(--text-muted)]'
                            />
                          </div>
                        </TableCell>

                        <TableCell className='space-y-0.5'>
                          <div
                            className={cn(
                              'text-[13px] font-medium',
                              isVoid
                                ? 'text-[var(--text-secondary)]'
                                : 'text-[var(--text-primary)]'
                            )}
                          >
                            {invoice.organization_name}
                          </div>
                          <div className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
                            {invoice.organization_slug}
                          </div>
                        </TableCell>

                        <TableCell
                          className={cn(
                            'font-mono-tabular text-right text-[13px] whitespace-nowrap',
                            isVoid
                              ? 'font-medium text-[var(--text-muted)] line-through'
                              : 'font-semibold text-[var(--text-primary)]'
                          )}
                        >
                          {formatFiatCents(
                            invoice.amount_cents,
                            invoice.currency,
                            registry
                          )}
                        </TableCell>

                        <TableCell>
                          <Badge variant={isVoid ? 'secondary' : 'success'}>
                            <span
                              aria-hidden='true'
                              className={cn(
                                'size-1.5 shrink-0 rounded-full',
                                isVoid
                                  ? 'bg-[var(--text-muted)]'
                                  : 'bg-[var(--status-success)]'
                              )}
                            />
                            {isVoid ? '已作废' : '已开具'}
                          </Badge>
                        </TableCell>

                        <TableCell
                          className={cn(
                            'font-mono-tabular text-[12.5px] whitespace-nowrap',
                            isVoid
                              ? 'text-[var(--text-muted)]'
                              : 'text-[var(--text-secondary)]'
                          )}
                        >
                          {formatDateTime(invoice.issued_at)}
                        </TableCell>

                        <TableCell className='w-px text-right whitespace-nowrap'>
                          {!isVoid ? (
                            <Button
                              type='button'
                              size='sm'
                              variant='ghost'
                              className='font-medium text-[var(--status-danger)] hover:bg-[var(--status-danger-bg)] hover:text-[var(--status-danger)]'
                              onClick={() => setVoidTarget(invoice)}
                            >
                              <Ban className='size-3.5' />
                              作废发票
                            </Button>
                          ) : (
                            <span className='px-2 text-[12px] text-[var(--text-muted)]'>
                              已归档
                            </span>
                          )}
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </DataTableCard>
          )}
        </QueryContent>
      )}

      <InvoiceVoidDialog
        key={voidTarget?.id ?? 'none'}
        invoice={voidTarget}
        registry={registry}
        onClose={() => setVoidTarget(null)}
      />
    </div>
  )
}
