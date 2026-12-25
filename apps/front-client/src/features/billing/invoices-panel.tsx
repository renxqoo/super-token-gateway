import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { commerceApi } from '@/api'
import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { formatFiatCents } from '@gateway/console-ui/lib/money'
import { safeExternalHttpUrl } from '@gateway/console-ui/lib/safe-url'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { SectionCard } from '@gateway/console-ui/page/section-card'
import { DataGrid } from '@gateway/console-ui/table'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { Download, ExternalLink } from 'lucide-react'
import { toast } from 'sonner'
import { type InvoiceRecord, type InvoiceStatus } from '@/api/commerce'
import { describeError } from '@/lib/api-error'
import { triggerCsvDownload } from '@/lib/download'
import { useCurrencies } from '@/hooks/use-currencies'
import { StatusBadge } from '@/components/display/status-badge'

export function InvoicesPanel({ orgId }: { orgId: string }) {
  const { byCode } = useCurrencies()
  const [statusFilter, setStatusFilter] = useState<'ALL' | InvoiceStatus>('ALL')
  const [exporting, setExporting] = useState(false)

  const activeStatus = statusFilter !== 'ALL' ? statusFilter : undefined
  const query = useQuery({
    queryKey: ['client-invoices', orgId, activeStatus],
    queryFn: () =>
      commerceApi.listInvoices(orgId, {
        limit: 100,
        ...(activeStatus ? { status: activeStatus } : {}),
      }),
  })

  async function handleExportCsv() {
    setExporting(true)
    try {
      const csv = await commerceApi.exportInvoicesCsv(orgId)
      triggerCsvDownload(`invoices-${orgId.slice(0, 8)}.csv`, csv)
      toast.success('发票明细 CSV 已导出')
    } catch (err) {
      toast.error(describeError(err).message)
    } finally {
      setExporting(false)
    }
  }

  const columns: ColumnDef<InvoiceRecord>[] = [
    {
      accessorKey: 'invoice_number',
      header: '发票编号',
      cell: ({ row }) => (
        <CopyableText
          value={row.original.invoice_number}
          className='font-mono text-xs'
        />
      ),
    },
    {
      accessorKey: 'status',
      header: '状态',
      cell: ({ row }) => (
        <StatusBadge domain='invoiceStatus' value={row.original.status} />
      ),
    },
    {
      id: 'amount',
      header: '金额',
      cell: ({ row }) => (
        <span className='font-mono'>
          {formatFiatCents(
            row.original.amount_cents,
            row.original.currency,
            byCode
          )}
        </span>
      ),
    },
    {
      accessorKey: 'issued_at',
      header: '开具时间',
      cell: ({ row }) => formatDateTime(row.original.issued_at),
    },
    {
      accessorKey: 'payment_order_id',
      header: '关联订单',
      cell: ({ row }) => (
        <CopyableText
          value={row.original.payment_order_id}
          className='font-mono text-xs'
        />
      ),
    },
    {
      id: 'pdf',
      header: '电子票据',
      cell: ({ row }) => {
        const safePdfUrl = safeExternalHttpUrl(row.original.external_pdf_url)
        return safePdfUrl ? (
          <Button size='sm' variant='outline' asChild>
            <a href={safePdfUrl} target='_blank' rel='noopener noreferrer'>
              下载 PDF <ExternalLink className='size-3.5' />
            </a>
          </Button>
        ) : (
          <span className='text-xs text-muted-foreground'>—</span>
        )
      },
    },
  ]

  return (
    <SectionCard
      title='发票与账单导出'
      description='查看已完成支付订单开具的发票记录、下载外部 PDF 发票或导出完整发票 CSV。'
      actions={
        <div className='flex flex-wrap items-center gap-2'>
          <Select
            value={statusFilter}
            onValueChange={(value) =>
              setStatusFilter(value as 'ALL' | InvoiceStatus)
            }
          >
            <SelectTrigger
              className='h-8 w-32 text-xs'
              aria-label='按发票状态筛选'
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='ALL'>全部状态</SelectItem>
              <SelectItem value='ISSUED'>已开具</SelectItem>
              <SelectItem value='VOID'>已作废</SelectItem>
            </SelectContent>
          </Select>
          <Button
            size='sm'
            variant='outline'
            disabled={exporting}
            onClick={() => void handleExportCsv()}
          >
            <Download /> 导出发票 CSV
          </Button>
        </div>
      }
    >
      <QueryContent query={query}>
        {({ items }) => (
          <DataGrid
            rows={items}
            columns={columns}
            getRowId={(row) => row.id}
            emptyText='暂无已开具的发票记录。'
          />
        )}
      </QueryContent>
    </SectionCard>
  )
}
