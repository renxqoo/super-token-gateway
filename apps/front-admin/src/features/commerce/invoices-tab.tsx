import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { opsApi } from '@/api'
import { AlertTriangle, Ban, Download } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminInvoiceRecord } from '@/api/ops'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { formatFiatCents } from '@/lib/money'
import { cn } from '@/lib/utils'
import { uuidSchema } from '@/lib/validation'
import { useCurrencies } from '@/hooks/use-currencies'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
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
import { Textarea } from '@/components/ui/textarea'
import { CopyableText } from '@/components/display/copyable-text'
import { DataTableCard } from '@/components/page/data-table-card'
import { EmptyState } from '@/components/page/empty-state'
import { FilterToolbar } from '@/components/page/filter-toolbar'
import { QueryContent } from '@/components/page/query-content'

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
  const [voidConfirmed, setVoidConfirmed] = useState(false)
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
      if (!voidConfirmed) throw new Error('请先勾选不可逆作废确认')
      return opsApi.voidInvoice(voidTarget.id, { reason: voidReason.trim() })
    },
    onSuccess: () => {
      toast.success('发票已作废（VOID）')
      void queryClient.invalidateQueries({ queryKey: ['admin-invoices'] })
      setVoidTarget(null)
      setVoidReason('')
      setVoidConfirmed(false)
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
                              onClick={() => {
                                setVoidTarget(invoice)
                                setVoidReason('')
                                setVoidConfirmed(false)
                                setVoidError(null)
                              }}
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

      <Dialog
        open={Boolean(voidTarget)}
        onOpenChange={(next) => !next && setVoidTarget(null)}
      >
        <DialogContent className='gap-0 overflow-hidden p-0 sm:max-w-[480px]'>
          <DialogHeader className='border-b border-[var(--border-subtle)] px-6 py-4'>
            <DialogTitle className='text-[15px] font-semibold'>
              确认作废发票
              {voidTarget && (
                <>
                  {' · '}
                  <span className='font-mono-tabular text-[13.5px] text-[var(--status-danger)]'>
                    {voidTarget.invoice_number}
                  </span>
                </>
              )}
            </DialogTitle>
            <DialogDescription>
              作废操作将永久留痕并同步写入平台管理审计日志。
            </DialogDescription>
          </DialogHeader>

          {voidTarget && (
            <form
              onSubmit={(event) => {
                event.preventDefault()
                setVoidError(null)
                voidMutation.mutate()
              }}
            >
              <div className='space-y-4 px-6 py-5'>
                {voidError && (
                  <Alert variant='destructive'>
                    <AlertDescription>{voidError}</AlertDescription>
                  </Alert>
                )}

                <div className='token-well flex items-center justify-between gap-3 px-3.5 py-2.5'>
                  <div className='min-w-0'>
                    <div className='truncate text-[12.5px] font-semibold text-[var(--text-primary)]'>
                      {voidTarget.organization_name}
                    </div>
                    <div className='font-mono-tabular mt-0.5 truncate text-[11.5px] text-[var(--text-muted)]'>
                      关联订单 {voidTarget.payment_order_id}
                    </div>
                  </div>
                  <div className='shrink-0 text-right'>
                    <div className='text-[11px] text-[var(--text-muted)]'>
                      发票金额
                    </div>
                    <div className='font-mono-tabular text-[13.5px] font-bold text-[var(--text-primary)]'>
                      {formatFiatCents(
                        voidTarget.amount_cents,
                        voidTarget.currency,
                        registry
                      )}
                    </div>
                  </div>
                </div>

                <div className='flex items-start gap-2.5 rounded-xl border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] px-3.5 py-3 text-[12.5px] text-[var(--status-danger)]'>
                  <AlertTriangle
                    aria-hidden='true'
                    className='mt-0.5 size-4 shrink-0'
                  />
                  <div>
                    <div className='font-semibold'>不可逆操作提示</div>
                    <div className='mt-0.5 leading-relaxed'>
                      状态将永久由{' '}
                      <span className='font-mono-tabular font-semibold'>
                        ISSUED
                      </span>{' '}
                      变更为{' '}
                      <span className='font-mono-tabular font-semibold'>
                        VOID
                      </span>
                      ，不可恢复，并写入管理审计日志。
                    </div>
                  </div>
                </div>

                <div className='space-y-1.5'>
                  <div className='flex items-center gap-1'>
                    <Label htmlFor='inv-void-reason'>作废原因</Label>
                    <span
                      aria-hidden='true'
                      className='text-[var(--status-danger)]'
                    >
                      *
                    </span>
                  </div>
                  <Textarea
                    id='inv-void-reason'
                    rows={3}
                    autoFocus
                    value={voidReason}
                    onChange={(event) => setVoidReason(event.target.value)}
                    placeholder='请输入作废原因（必填），例如：客户主体名称变更需重新开票'
                    className='min-h-20 resize-none'
                    required
                  />
                </div>

                <label
                  htmlFor='invoice-void-confirm'
                  className='flex cursor-pointer items-center gap-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3 py-2 text-[12px] text-[var(--text-primary)] select-none'
                >
                  <Checkbox
                    id='invoice-void-confirm'
                    checked={voidConfirmed}
                    onCheckedChange={(checked) =>
                      setVoidConfirmed(checked === true)
                    }
                  />
                  <span>
                    确认永久作废该发票（ISSUED → VOID），知悉不可恢复。
                  </span>
                </label>
              </div>

              <DialogFooter className='border-t border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-6 py-3.5'>
                <Button
                  type='button'
                  variant='outline'
                  disabled={voidMutation.isPending}
                  onClick={() => setVoidTarget(null)}
                >
                  取消
                </Button>
                <Button
                  type='submit'
                  variant='destructive'
                  disabled={voidMutation.isPending || !voidConfirmed}
                >
                  {voidMutation.isPending ? '处理中…' : '确认作废'}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
