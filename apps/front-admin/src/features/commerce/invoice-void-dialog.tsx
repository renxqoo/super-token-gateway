import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { invoicesApi } from '@/api'
import {
  formatFiatCents,
  type CurrencyRegistry,
} from '@gateway/console-ui/lib/money'
import { Alert, AlertDescription } from '@gateway/console-ui/ui/alert'
import { Button } from '@gateway/console-ui/ui/button'
import { Checkbox } from '@gateway/console-ui/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@gateway/console-ui/ui/dialog'
import { Label } from '@gateway/console-ui/ui/label'
import { Textarea } from '@gateway/console-ui/ui/textarea'
import { AlertTriangle } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminInvoiceRecord } from '@/api/invoices'
import { describeError } from '@/lib/api-error'

export function InvoiceVoidDialog({
  invoice,
  registry,
  onClose,
}: {
  invoice: AdminInvoiceRecord | null
  registry: CurrencyRegistry
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const [reason, setReason] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const voidMutation = useMutation({
    mutationFn: () => {
      if (!invoice) throw new Error('未选择发票')
      if (!reason.trim()) throw new Error('请填写发票作废原因')
      if (!confirmed) throw new Error('请先勾选不可逆作废确认')
      return invoicesApi.voidInvoice(invoice.id, { reason: reason.trim() })
    },
    onSuccess: () => {
      toast.success('发票已作废（VOID）')
      void queryClient.invalidateQueries({ queryKey: ['admin-invoices'] })
      void queryClient.invalidateQueries({ queryKey: ['admin-org-invoices'] })
      onClose()
    },
    onError: (err) => setError(describeError(err).message),
  })

  return (
    <Dialog open={Boolean(invoice)} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='gap-0 overflow-hidden p-0 sm:max-w-[480px]'>
        <DialogHeader className='border-b border-[var(--border-subtle)] px-6 py-4'>
          <DialogTitle className='text-[15px] font-semibold'>
            确认作废发票
            {invoice && (
              <>
                {' · '}
                <span className='font-mono-tabular text-[13.5px] text-[var(--status-danger)]'>
                  {invoice.invoice_number}
                </span>
              </>
            )}
          </DialogTitle>
          <DialogDescription>
            作废操作将永久留痕并同步写入平台管理审计日志。
          </DialogDescription>
        </DialogHeader>

        {invoice && (
          <form
            onSubmit={(event) => {
              event.preventDefault()
              setError(null)
              voidMutation.mutate()
            }}
          >
            <div className='space-y-4 px-6 py-5'>
              {error && (
                <Alert variant='destructive'>
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              )}

              <div className='token-well flex items-center justify-between gap-3 px-3.5 py-2.5'>
                <div className='min-w-0'>
                  <div className='truncate text-[12.5px] font-semibold text-[var(--text-primary)]'>
                    {invoice.organization_name}
                  </div>
                  <div className='font-mono-tabular mt-0.5 truncate text-[11.5px] text-[var(--text-muted)]'>
                    关联订单 {invoice.payment_order_id}
                  </div>
                </div>
                <div className='shrink-0 text-right'>
                  <div className='text-[11px] text-[var(--text-muted)]'>
                    发票金额
                  </div>
                  <div className='font-mono-tabular text-[13.5px] font-bold text-[var(--text-primary)]'>
                    {formatFiatCents(
                      invoice.amount_cents,
                      invoice.currency,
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
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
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
                  checked={confirmed}
                  onCheckedChange={(checked) => setConfirmed(checked === true)}
                />
                <span>确认永久作废该发票（ISSUED → VOID），知悉不可恢复。</span>
              </label>
            </div>

            <DialogFooter className='border-t border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-6 py-3.5'>
              <Button
                type='button'
                variant='outline'
                disabled={voidMutation.isPending}
                onClick={onClose}
              >
                取消
              </Button>
              <Button
                type='submit'
                variant='destructive'
                disabled={voidMutation.isPending || !confirmed}
              >
                {voidMutation.isPending ? '处理中…' : '确认作废'}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
