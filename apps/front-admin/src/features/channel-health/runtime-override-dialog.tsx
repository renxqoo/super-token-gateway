import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { channelHealthApi } from '@/api'
import {
  isoToLocalInput,
  localInputToIso,
} from '@gateway/console-ui/lib/datetime'
import { Alert, AlertDescription } from '@gateway/console-ui/ui/alert'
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { toast } from 'sonner'
import {
  type ChannelForcedStatus,
  type ChannelHealthSummaryItem,
} from '@/api/channel-health'
import { describeError } from '@/lib/api-error'
import { ProviderBadge } from '@/components/display/provider-badge'

type RuntimeOverrideDialogProps = {
  item: ChannelHealthSummaryItem
  onClose: () => void
}

export function RuntimeOverrideDialog({
  item,
  onClose,
}: RuntimeOverrideDialogProps) {
  const queryClient = useQueryClient()
  const existing = item.runtime_override
  const [forcedStatus, setForcedStatus] = useState<ChannelForcedStatus>(
    existing?.forced_status ?? 'DRAINING'
  )
  const [weightOverride, setWeightOverride] = useState(
    existing?.weight_override !== null &&
      existing?.weight_override !== undefined
      ? String(existing.weight_override)
      : ''
  )
  const [priorityOverride, setPriorityOverride] = useState(
    existing?.priority_override !== null &&
      existing?.priority_override !== undefined
      ? String(existing.priority_override)
      : ''
  )
  const [reason, setReason] = useState(existing?.reason ?? '')
  const [expiresAt, setExpiresAt] = useState(
    isoToLocalInput(existing?.expires_at ?? undefined)
  )
  const [error, setError] = useState<string | null>(null)

  const upsertMutation = useMutation({
    mutationFn: () => {
      let parsedWeight: number | null = null
      if (weightOverride.trim()) {
        const w = Number(weightOverride.trim())
        if (!Number.isInteger(w) || w < 0 || w > 100_000) {
          throw new Error('临时权重须为 0–100,000 整数')
        }
        parsedWeight = w
      }
      let parsedPriority: number | null = null
      if (priorityOverride.trim()) {
        const p = Number(priorityOverride.trim())
        if (!Number.isInteger(p) || p < 0 || p > 100_000) {
          throw new Error('临时优先级须为 0–100,000 整数')
        }
        parsedPriority = p
      }
      const expiresIso = expiresAt
        ? localInputToIso(expiresAt, existing?.expires_at)
        : null
      if (expiresAt && !expiresIso) {
        throw new Error('过期时间格式无效')
      }
      return channelHealthApi.upsertRuntimeOverride(item.channel_id, {
        forced_status: forcedStatus,
        weight_override: parsedWeight,
        priority_override: parsedPriority,
        reason: reason.trim() ? reason.trim() : null,
        expires_at: expiresIso ?? null,
      })
    },
    onSuccess: () => {
      toast.success('临时运行时覆盖已生效')
      void queryClient.invalidateQueries({
        queryKey: ['admin-channel-health-summary'],
      })
      void queryClient.invalidateQueries({
        queryKey: ['admin-channel-health-events'],
      })
      void queryClient.invalidateQueries({ queryKey: ['admin-action-items'] })
      onClose()
    },
    onError: (err) => setError(describeError(err).message),
  })

  const deleteMutation = useMutation({
    mutationFn: () => channelHealthApi.deleteRuntimeOverride(item.channel_id),
    onSuccess: () => {
      toast.success('临时运行时覆盖已清除')
      void queryClient.invalidateQueries({
        queryKey: ['admin-channel-health-summary'],
      })
      void queryClient.invalidateQueries({
        queryKey: ['admin-channel-health-events'],
      })
      void queryClient.invalidateQueries({ queryKey: ['admin-action-items'] })
      onClose()
    },
    onError: (err) => setError(describeError(err).message),
  })

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='flex max-h-[90svh] flex-col gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-[540px]'>
        <DialogHeader className='shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 py-4'>
          <div className='flex items-center gap-2.5'>
            <ProviderBadge provider={item.provider_preset} size='md' />
            <DialogTitle>临时运行时覆盖：{item.channel_name}</DialogTitle>
          </div>
          <DialogDescription>
            在不修改渠道静态配置的前提下临时摘流、停用或调整路由权重与优先级，到期自动恢复。
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            setError(null)
            upsertMutation.mutate()
          }}
          className='flex min-h-0 flex-1 flex-col overflow-hidden'
        >
          <div className='flex-1 space-y-4 overflow-y-auto overscroll-contain px-6 py-5'>
            {error && (
              <Alert variant='destructive'>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <div className='grid gap-1.5'>
              <Label htmlFor='ro-status'>强制状态（forced_status）</Label>
              <Select
                value={forcedStatus}
                onValueChange={(value) =>
                  setForcedStatus(value as ChannelForcedStatus)
                }
              >
                <SelectTrigger id='ro-status' className='w-full'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value='NORMAL'>正常（NORMAL）</SelectItem>
                  <SelectItem value='DRAINING'>临时摘流（DRAINING）</SelectItem>
                  <SelectItem value='DISABLED'>临时停用（DISABLED）</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className='grid gap-4 sm:grid-cols-2'>
              <div className='grid gap-1.5'>
                <Label htmlFor='ro-weight'>临时权重覆盖（可选）</Label>
                <Input
                  id='ro-weight'
                  type='number'
                  className='font-mono-tabular'
                  value={weightOverride}
                  onChange={(event) => setWeightOverride(event.target.value)}
                  placeholder={`默认 ${item.weight}`}
                />
              </div>
              <div className='grid gap-1.5'>
                <Label htmlFor='ro-priority'>临时优先级覆盖（可选）</Label>
                <Input
                  id='ro-priority'
                  type='number'
                  className='font-mono-tabular'
                  value={priorityOverride}
                  onChange={(event) => setPriorityOverride(event.target.value)}
                  placeholder={`默认 ${item.priority}`}
                />
              </div>
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='ro-expires'>自动失效时间（可选）</Label>
              <Input
                id='ro-expires'
                type='datetime-local'
                step={1}
                className='font-mono-tabular'
                value={expiresAt}
                onChange={(event) => setExpiresAt(event.target.value)}
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='ro-reason'>操作原因</Label>
              <Input
                id='ro-reason'
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder='例如：上游延迟升高，临时降权观察'
              />
            </div>
          </div>
          <DialogFooter className='shrink-0 flex-wrap justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-6 py-3.5 sm:justify-between'>
            <div>
              {existing && (
                <Button
                  type='button'
                  variant='destructive'
                  disabled={deleteMutation.isPending}
                  onClick={() => deleteMutation.mutate()}
                >
                  {deleteMutation.isPending ? '清除中…' : '清除覆盖'}
                </Button>
              )}
            </div>
            <div className='flex items-center gap-2'>
              <Button type='button' variant='outline' onClick={onClose}>
                取消
              </Button>
              <Button type='submit' disabled={upsertMutation.isPending}>
                {upsertMutation.isPending ? '保存中…' : '应用覆盖'}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
