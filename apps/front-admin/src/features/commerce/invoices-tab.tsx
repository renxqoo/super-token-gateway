import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { opsApi } from '@/api'
import { Ban, Download } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminInvoiceRecord } from '@/api/ops'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { formatFiatCents } from '@/lib/money'
import { uuidSchema } from '@/lib/validation'
import { useCurrencies } from '@/hooks/use-currencies'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { CopyableText } from '@/components/display/copyable-text'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'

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
  const queryClient = useQueryClient()
  const { registry } = useCurrencies()
  const [orgFilter, setOrgFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | 'ISSUED' | 'VOID'>(
    'all'
  )
  const [voidTarget, setVoidTarget] = useState<AdminInvoiceRecord | null>(null)
  const [voidReason, setVoidReason] = useState('')
  const [voidError, setVoidError] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)

  const trimmedOrg = orgFilter.trim()
  const orgValid = !trimmedOrg || uuidSchema.safeParse(trimmedOrg).success

  const invoicesQuery = useQuery({
    queryKey: ['admin-invoices', trimmedOrg, statusFilter],
    enabled: orgValid,
    queryFn: () =>
      opsApi.listInvoices({
        limit: 100,
        ...(trimmedOrg ? { organization_id: trimmedOrg } : {}),
        ...(statusFilter !== 'all' ? { status: statusFilter } : {}),
      }),
  })

  const voidMutation = useMutation({
    mutationFn: () => {
      if (!voidTarget) throw new Error('未选择发票')
      if (!voidReason.trim()) throw new Error('请填写发票作废原因')
      return opsApi.voidInvoice(voidTarget.id, { reason: voidReason.trim() })
    },
    onSuccess: () => {
      toast.success('发票已作废（VOID）')
      void queryClient.invalidateQueries({ queryKey: ['admin-invoices'] })
      setVoidTarget(null)
      setVoidReason('')
      setVoidError(null)
    },
    onError: (err) => setVoidError(describeError(err).message),
  })

  async function handleExportCsv() {
    setExporting(true)
    try {
      const csv = await opsApi.exportInvoicesCsv({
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
    <SectionCard
      title='平台全局发票管理'
      description='检索各租户已开具与已作废发票，支持防公式注入 CSV 导出及人工作废（ISSUED → VOID）。'
      actions={
        <Button
          size='sm'
          variant='outline'
          disabled={exporting || !orgValid}
          onClick={() => void handleExportCsv()}
        >
          <Download className='size-4' />
          {exporting ? '导出中…' : '导出 CSV'}
        </Button>
      }
    >
      <div className='flex flex-wrap items-center gap-3'>
        <Select
          value={statusFilter}
          onValueChange={(value) =>
            setStatusFilter(value as 'all' | 'ISSUED' | 'VOID')
          }
        >
          <SelectTrigger className='w-40'>
            <SelectValue placeholder='发票状态' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='all'>全部状态</SelectItem>
            <SelectItem value='ISSUED'>已开具（ISSUED）</SelectItem>
            <SelectItem value='VOID'>已作废（VOID）</SelectItem>
          </SelectContent>
        </Select>
        <Input
          value={orgFilter}
          onChange={(event) => setOrgFilter(event.target.value)}
          placeholder='按组织 UUID 筛选…'
          className='max-w-xs font-mono text-xs'
        />
        {!orgValid && (
          <span className='text-xs text-destructive'>
            请输入完整有效的组织 UUID
          </span>
        )}
      </div>

      {!orgValid ? (
        <div className='rounded-md border border-dashed p-8 text-center text-sm text-destructive'>
          请修正无效的组织 UUID 筛选条件后再查询发票记录。
        </div>
      ) : (
        <QueryContent query={invoicesQuery}>
          {({ items }) =>
            items.length === 0 ? (
              <div className='rounded-md border border-dashed p-8 text-center text-sm text-muted-foreground'>
                暂无匹配的发票记录。
              </div>
            ) : (
              <div className='overflow-x-auto rounded-md border'>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>发票号 / 订单</TableHead>
                      <TableHead>组织</TableHead>
                      <TableHead>金额</TableHead>
                      <TableHead>状态</TableHead>
                      <TableHead>开具时间</TableHead>
                      <TableHead className='text-right'>操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {items.map((invoice) => (
                      <TableRow key={invoice.id}>
                        <TableCell className='space-y-1'>
                          <div className='font-mono text-xs font-medium'>
                            {invoice.invoice_number}
                          </div>
                          <div className='text-xs text-muted-foreground'>
                            订单：
                            <CopyableText value={invoice.payment_order_id} />
                          </div>
                        </TableCell>
                        <TableCell className='space-y-0.5 text-xs'>
                          <div className='font-medium'>
                            {invoice.organization_name}
                          </div>
                          <div className='font-mono text-muted-foreground'>
                            {invoice.organization_slug}
                          </div>
                        </TableCell>
                        <TableCell className='font-mono text-sm tabular-nums'>
                          {formatFiatCents(
                            invoice.amount_cents,
                            invoice.currency,
                            registry
                          )}
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant={
                              invoice.status === 'ISSUED'
                                ? 'secondary'
                                : 'outline'
                            }
                          >
                            {invoice.status === 'ISSUED' ? '已开具' : '已作废'}
                          </Badge>
                        </TableCell>
                        <TableCell className='text-xs text-muted-foreground'>
                          {formatDateTime(invoice.issued_at)}
                        </TableCell>
                        <TableCell className='text-right'>
                          {invoice.status === 'ISSUED' ? (
                            <Button
                              type='button'
                              size='sm'
                              variant='outline'
                              onClick={() => {
                                setVoidTarget(invoice)
                                setVoidReason('')
                                setVoidError(null)
                              }}
                            >
                              <Ban className='size-3.5' /> 作废发票
                            </Button>
                          ) : (
                            <span className='text-xs text-muted-foreground'>
                              —
                            </span>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )
          }
        </QueryContent>
      )}

      <Dialog
        open={Boolean(voidTarget)}
        onOpenChange={(next) => !next && setVoidTarget(null)}
      >
        <DialogContent className='sm:max-w-md'>
          <DialogHeader>
            <DialogTitle>作废发票</DialogTitle>
            <DialogDescription>
              {voidTarget
                ? `作废发票 ${voidTarget.invoice_number}（不可恢复），原因将写入平台审计日志。`
                : ''}
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(event) => {
              event.preventDefault()
              setVoidError(null)
              voidMutation.mutate()
            }}
            className='space-y-4'
          >
            {voidError && (
              <Alert variant='destructive'>
                <AlertDescription>{voidError}</AlertDescription>
              </Alert>
            )}
            <div className='grid gap-1.5'>
              <Label htmlFor='inv-void-reason'>作废原因</Label>
              <Input
                id='inv-void-reason'
                value={voidReason}
                onChange={(event) => setVoidReason(event.target.value)}
                placeholder='例如：客户抬头变更需重新开票'
                required
              />
            </div>
            <DialogFooter>
              <Button
                type='button'
                variant='outline'
                onClick={() => setVoidTarget(null)}
              >
                取消
              </Button>
              <Button
                type='submit'
                variant='destructive'
                disabled={voidMutation.isPending}
              >
                {voidMutation.isPending ? '处理中…' : '确认作废'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </SectionCard>
  )
}
