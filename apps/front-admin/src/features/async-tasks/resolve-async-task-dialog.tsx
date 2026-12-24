import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { observabilityApi } from '@/api'
import { Check } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminAsyncTask } from '@/api/observability'
import { describeError } from '@/lib/api-error'
import { formatCurrencyAtoms } from '@/lib/money'
import { cn } from '@/lib/utils'
import { useCurrencies } from '@/hooks/use-currencies'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Amount } from '@/components/display/amount'
import { ProviderBadge } from '@/components/display/provider-badge'

export function ResolveAsyncTaskDialog({
  task,
  onClose,
}: {
  task: AdminAsyncTask
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const { registry } = useCurrencies()
  const [action, setAction] = useState<'APPROVE_REFUND' | 'DENY_REFUND'>(
    'APPROVE_REFUND'
  )
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: () => {
      if (!reason.trim()) throw new Error('请填写人工复核理由')
      return observabilityApi.resolveAsyncTask(task.id, {
        action,
        reason: reason.trim(),
      })
    },
    onSuccess: ({ data }) => {
      toast.success(
        data.action === 'REFUND'
          ? '已批准异步任务退款并入账'
          : '已驳回该异步任务退款申请'
      )
      void queryClient.invalidateQueries({ queryKey: ['admin-async-tasks'] })
      void queryClient.invalidateQueries({ queryKey: ['admin-action-items'] })
      onClose()
    },
    onError: (err) => setError(describeError(err).message),
  })

  const refundDisplay =
    task.charge_cost_atoms && task.charge_currency
      ? formatCurrencyAtoms(task.charge_cost_atoms, task.charge_currency, {
          registry,
        })
      : null

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='gap-0 overflow-hidden p-0 sm:max-w-[540px]'>
        <DialogHeader className='border-b border-[var(--border-subtle)] px-6 py-4'>
          <DialogTitle className='text-[15px] font-semibold'>
            人工复核异步任务退款
          </DialogTitle>
          <DialogDescription className='sr-only'>
            选择批准退款或驳回退款并填写复核说明。
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            setError(null)
            mutation.mutate()
          }}
        >
          <div className='space-y-5 px-6 py-5'>
            {error && (
              <Alert variant='destructive'>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}

            <div className='token-well flex items-center justify-between gap-4 px-4 py-3'>
              <div className='min-w-0 space-y-1'>
                <div className='flex items-center gap-2'>
                  <ProviderBadge provider={task.model_public_id} />
                  <span className='font-mono-tabular text-[12.5px] font-semibold text-[var(--text-primary)]'>
                    {task.model_public_id}
                  </span>
                  <span className='font-mono-tabular truncate text-[11.5px] text-[var(--text-muted)]'>
                    · {task.public_id}
                  </span>
                </div>
                <div className='font-mono-tabular text-[11.5px] font-medium text-[var(--status-warning)]'>
                  {task.failure_category ?? 'MANUAL_REVIEW'} · 上游已计费:{' '}
                  {task.upstream_billed ? '是' : '否'}
                </div>
              </div>
              {task.charge_cost_atoms && task.charge_currency && (
                <div className='shrink-0 text-right'>
                  <div className='text-[11px] text-[var(--text-muted)]'>
                    待裁决金额
                  </div>
                  <div className='text-[14px] font-bold text-[var(--text-primary)]'>
                    <Amount
                      atoms={task.charge_cost_atoms}
                      currency={task.charge_currency}
                      registry={registry}
                    />
                  </div>
                </div>
              )}
            </div>

            <div className='space-y-2'>
              <div className='text-[12.5px] font-semibold text-[var(--text-primary)]'>
                复核裁决
              </div>
              <div
                role='radiogroup'
                aria-label='复核裁决'
                className='grid grid-cols-1 gap-3 sm:grid-cols-2'
              >
                <button
                  type='button'
                  role='radio'
                  aria-checked={action === 'APPROVE_REFUND'}
                  onClick={() => setAction('APPROVE_REFUND')}
                  className={cn(
                    'rounded-xl p-3.5 text-left whitespace-normal transition-colors',
                    action === 'APPROVE_REFUND'
                      ? 'border-2 border-[var(--brand-primary)] bg-[var(--brand-soft)]'
                      : 'border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-subtle)]'
                  )}
                >
                  <div className='flex items-center justify-between gap-2'>
                    <span
                      className={cn(
                        'text-[13px] font-semibold',
                        action === 'APPROVE_REFUND'
                          ? 'text-[var(--brand-on-soft)]'
                          : 'text-[var(--text-primary)]'
                      )}
                    >
                      批准退款
                    </span>
                    {action === 'APPROVE_REFUND' ? (
                      <Check
                        aria-hidden='true'
                        className='size-4 shrink-0 text-[var(--brand-primary)]'
                      />
                    ) : (
                      <span
                        aria-hidden='true'
                        className='size-4 shrink-0 rounded-full border border-[var(--border-strong)]'
                      />
                    )}
                  </div>
                  <div className='font-mono-tabular mt-1 text-[11px] font-semibold text-[var(--status-success)]'>
                    APPROVE_REFUND
                  </div>
                  <div className='mt-1.5 text-[11.5px] leading-snug text-[var(--text-secondary)]'>
                    {refundDisplay
                      ? `按原扣费路径全额退回 ${refundDisplay} 至客户钱包。`
                      : '按原扣费路径全额退回至客户钱包。'}
                  </div>
                </button>

                <button
                  type='button'
                  role='radio'
                  aria-checked={action === 'DENY_REFUND'}
                  onClick={() => setAction('DENY_REFUND')}
                  className={cn(
                    'rounded-xl p-3.5 text-left whitespace-normal transition-colors',
                    action === 'DENY_REFUND'
                      ? 'border-2 border-[var(--status-danger)] bg-[var(--status-danger-bg)]'
                      : 'border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-subtle)]'
                  )}
                >
                  <div className='flex items-center justify-between gap-2'>
                    <span
                      className={cn(
                        'text-[13px] font-semibold',
                        action === 'DENY_REFUND'
                          ? 'text-[var(--status-danger)]'
                          : 'text-[var(--text-primary)]'
                      )}
                    >
                      驳回退款
                    </span>
                    {action === 'DENY_REFUND' ? (
                      <Check
                        aria-hidden='true'
                        className='size-4 shrink-0 text-[var(--status-danger)]'
                      />
                    ) : (
                      <span
                        aria-hidden='true'
                        className='size-4 shrink-0 rounded-full border border-[var(--border-strong)]'
                      />
                    )}
                  </div>
                  <div className='font-mono-tabular mt-1 text-[11px] font-semibold text-[var(--status-danger)]'>
                    DENY_REFUND
                  </div>
                  <div
                    className={cn(
                      'mt-1.5 text-[11.5px] leading-snug',
                      action === 'DENY_REFUND'
                        ? 'text-[var(--text-secondary)]'
                        : 'text-[var(--text-muted)]'
                    )}
                  >
                    维持原计费状态并关闭人工复核工单。
                  </div>
                </button>
              </div>
            </div>

            <div className='space-y-1.5'>
              <div className='flex items-center gap-1'>
                <Label
                  htmlFor='at-resolve-reason'
                  className='text-[12.5px] font-semibold'
                >
                  复核说明
                </Label>
                <span
                  aria-hidden='true'
                  className='text-[var(--status-danger)]'
                >
                  *
                </span>
              </div>
              <Textarea
                id='at-resolve-reason'
                rows={3}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder='例如：核实上游未产出视频且未扣费，批准全额退还'
                className='resize-none text-[12.5px]'
                required
              />
            </div>
          </div>

          <DialogFooter className='border-t border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-6 py-3.5'>
            <Button type='button' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button
              type='submit'
              variant={action === 'DENY_REFUND' ? 'destructive' : 'default'}
              disabled={mutation.isPending}
            >
              {mutation.isPending
                ? '提交中…'
                : action === 'APPROVE_REFUND'
                  ? '批准退款'
                  : '驳回退款'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
