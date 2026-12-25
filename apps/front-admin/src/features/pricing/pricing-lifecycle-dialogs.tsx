import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { pricingApi } from '@/api'
import {
  formatDateTime,
  localInputToIso,
} from '@gateway/console-ui/lib/datetime'
import { cn } from '@gateway/console-ui/lib/utils'
import { Alert, AlertDescription } from '@gateway/console-ui/ui/alert'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@gateway/console-ui/ui/dialog'
import { Input } from '@gateway/console-ui/ui/input'
import { Label } from '@gateway/console-ui/ui/label'
import { AlertTriangle } from 'lucide-react'
import { toast } from 'sonner'
import { type PriceVersionView } from '@/api/pricing'
import { describeError } from '@/lib/api-error'
import { operationLabel } from '@/lib/pricing'
import { StatusBadge } from '@/components/display/status-badge'

export function PricingCancelDialog({
  version,
  modelPublicId,
  onClose,
}: {
  version: PriceVersionView | null
  modelPublicId: string
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: () =>
      pricingApi.cancelPriceVersion(
        version!.id,
        reason.trim() ? { reason: reason.trim() } : {}
      ),
    onSuccess: () => {
      toast.success('预约价目已撤销，原记录保留审计留痕')
      void queryClient.invalidateQueries({
        queryKey: ['admin-pricing-versions'],
      })
      onClose()
    },
    onError: (err) => {
      setError(describeError(err).message)
    },
  })

  if (!version) return null

  return (
    <Dialog open={Boolean(version)} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='sm:max-w-[500px]'>
        <DialogHeader>
          <DialogTitle>撤销待生效预约价目</DialogTitle>
          <DialogDescription>
            撤销后该预约不会到达生效态，历史记录以「已撤销」留痕保存，不影响当前正在生效的价卡。
          </DialogDescription>
        </DialogHeader>

        <form
          onSubmit={(event) => {
            event.preventDefault()
            setError(null)
            mutation.mutate()
          }}
          className='space-y-4'
        >
          {error && (
            <Alert variant='destructive'>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          <div className='space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-3.5 text-[12.5px]'>
            <div className='flex flex-wrap items-center gap-2'>
              <span className='font-mono-tabular font-semibold text-[var(--text-primary)]'>
                {modelPublicId}
              </span>
              <Badge variant='secondary' className='font-mono-tabular'>
                v{version.version}
              </Badge>
              <StatusBadge domain='pricingSide' value={version.side} />
              <StatusBadge domain='currency' value={version.currency} />
            </div>
            <div className='font-mono-tabular text-[12px] text-[var(--text-secondary)]'>
              操作：{operationLabel(version.operation)} · 预约生效：
              {formatDateTime(version.effective_from)}
            </div>
          </div>

          <div className='grid gap-1.5'>
            <Label htmlFor='pv-cancel-reason'>撤销原因（可选）</Label>
            <Input
              id='pv-cancel-reason'
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder='例如：单价误填 / 取消涨价计划'
              maxLength={500}
            />
          </div>

          <DialogFooter>
            <Button type='button' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button
              type='submit'
              variant='destructive'
              disabled={mutation.isPending}
            >
              {mutation.isPending ? '撤销中…' : '确认撤销预约'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function PricingRetireDialog({
  version,
  modelPublicId,
  onClose,
}: {
  version: PriceVersionView | null
  modelPublicId: string
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const [retireMode, setRetireMode] = useState<'immediate' | 'scheduled'>(
    'immediate'
  )
  const [effectiveTo, setEffectiveTo] = useState('')
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: () => {
      if (retireMode === 'scheduled') {
        const iso = localInputToIso(effectiveTo)
        if (!iso) {
          throw new Error('请选择有效的预约停用时间')
        }
        return pricingApi.retirePriceVersion(version!.id, {
          effective_to: iso,
          ...(reason.trim() ? { reason: reason.trim() } : {}),
        })
      }
      return pricingApi.retirePriceVersion(
        version!.id,
        reason.trim() ? { reason: reason.trim() } : {}
      )
    },
    onSuccess: () => {
      toast.success(
        retireMode === 'immediate'
          ? '价目版本已停用并刷新网关配置纪元'
          : '已设置预约停用时间并刷新网关配置纪元'
      )
      void queryClient.invalidateQueries({
        queryKey: ['admin-pricing-versions'],
      })
      onClose()
    },
    onError: (err) => {
      setError(describeError(err).message)
    },
  })

  if (!version) return null

  return (
    <Dialog open={Boolean(version)} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='sm:max-w-[520px]'>
        <DialogHeader>
          <DialogTitle>停用价目版本</DialogTitle>
          <DialogDescription>
            停用后该维度价卡不再参与计费且绝不会复活更早历史版本，历史账单与审计记录保持完全可追溯。
          </DialogDescription>
        </DialogHeader>

        <form
          onSubmit={(event) => {
            event.preventDefault()
            setError(null)
            mutation.mutate()
          }}
          className='space-y-4'
        >
          {error && (
            <Alert variant='destructive'>
              <AlertTriangle className='size-4' />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          <div className='space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-3.5 text-[12.5px]'>
            <div className='flex flex-wrap items-center gap-2'>
              <span className='font-mono-tabular font-semibold text-[var(--text-primary)]'>
                {modelPublicId}
              </span>
              <Badge variant='secondary' className='font-mono-tabular'>
                v{version.version}
              </Badge>
              <StatusBadge domain='pricingSide' value={version.side} />
              <StatusBadge domain='currency' value={version.currency} />
            </div>
            <div className='font-mono-tabular text-[12px] text-[var(--text-secondary)]'>
              操作：{operationLabel(version.operation)} · 生效自：
              {formatDateTime(version.effective_from)}
            </div>
            <p className='text-[11.5px] text-[var(--text-muted)]'>
              {version.side === 'CUSTOMER'
                ? '停用独立币种价卡后，若存在其他币种价卡及活跃汇率将自动折算，否则进入未定价态。'
                : '若存在生效或待生效的 cost_plus 客户公式价卡依赖此上游成本，系统将自动拦截以防计费故障。'}
            </p>
          </div>

          <div className='grid gap-2'>
            <Label>停用方式</Label>
            <div
              className='grid grid-cols-2 gap-2'
              role='radiogroup'
              aria-label='停用方式'
            >
              {(
                [
                  { id: 'immediate', label: '立即停用' },
                  { id: 'scheduled', label: '预约停用时间' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type='button'
                  role='radio'
                  aria-checked={retireMode === opt.id}
                  onClick={() => {
                    setRetireMode(opt.id)
                    setError(null)
                  }}
                  className={cn(
                    'rounded-lg border px-3 py-2 text-left text-[12.5px] font-medium transition-colors',
                    retireMode === opt.id
                      ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand-on-soft)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)]'
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {retireMode === 'scheduled' && (
            <div className='grid gap-1.5'>
              <Label htmlFor='pv-retire-eff-to'>停用生效时间</Label>
              <Input
                id='pv-retire-eff-to'
                type='datetime-local'
                step={1}
                value={effectiveTo}
                onChange={(e) => setEffectiveTo(e.target.value)}
                className='font-mono-tabular'
              />
            </div>
          )}

          <div className='grid gap-1.5'>
            <Label htmlFor='pv-retire-reason'>停用原因（可选）</Label>
            <Input
              id='pv-retire-reason'
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder='例如：改走 USD 实时汇率折算 / 暂停该币种报价'
              maxLength={500}
            />
          </div>

          <DialogFooter>
            <Button type='button' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button
              type='submit'
              variant='destructive'
              disabled={mutation.isPending}
            >
              {mutation.isPending
                ? '提交中…'
                : retireMode === 'immediate'
                  ? '确认立即停用'
                  : '确认预约停用'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
