import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { channelsApi } from '@/api'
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
import { toast } from 'sonner'
import { type ChannelKey, type UpdateChannelKeyInput } from '@/api/channels'
import { describeError } from '@/lib/api-error'

export function EditChannelKeyDialog({
  channelId,
  channelKey,
  onClose,
}: {
  channelId: string
  channelKey: ChannelKey
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const [label, setLabel] = useState(channelKey.label)
  const [weight, setWeight] = useState(String(channelKey.weight))
  const [secret, setSecret] = useState('')
  const [error, setError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: () => {
      const trimmedLabel = label.trim()
      if (!trimmedLabel) throw new Error('请填写密钥标签')
      const parsedWeight = Number(weight)
      if (!Number.isInteger(parsedWeight) || parsedWeight < 0) {
        throw new Error('权重须为非负整数')
      }
      const trimmedSecret = secret.trim()
      const payload: UpdateChannelKeyInput = {
        label: trimmedLabel,
        weight: parsedWeight,
        ...(trimmedSecret ? { secret: trimmedSecret } : {}),
      }
      return channelsApi.updateKey(channelId, channelKey.id, payload)
    },
    onSuccess: () => {
      toast.success(secret.trim() ? '密钥已轮换并更新' : '密钥配置已更新')
      void queryClient.invalidateQueries({
        queryKey: ['admin-channel-keys', channelId],
      })
      void queryClient.invalidateQueries({
        queryKey: ['admin-channel-health-summary'],
      })
      onClose()
    },
    onError: (err) => setError(describeError(err).message),
  })

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='sm:max-w-[480px]'>
        <DialogHeader>
          <DialogTitle>编辑 / 轮换密钥：{channelKey.label}</DialogTitle>
          <DialogDescription>
            当前掩码{' '}
            <span className='font-mono-tabular font-medium text-[var(--text-primary)]'>
              {channelKey.secret_hint}
            </span>{' '}
            · 留空新密钥则仅更新标签与权重。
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
          <div className='grid gap-4 sm:grid-cols-3'>
            <div className='grid gap-1.5 sm:col-span-2'>
              <Label htmlFor='eck-label'>密钥标签</Label>
              <Input
                id='eck-label'
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                required
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='eck-weight'>密钥权重</Label>
              <Input
                id='eck-weight'
                type='number'
                className='font-mono-tabular'
                value={weight}
                onChange={(event) => setWeight(event.target.value)}
                required
              />
            </div>
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='eck-secret'>新上游密钥（留空表示不轮换密钥）</Label>
            <Input
              id='eck-secret'
              type='password'
              autoComplete='new-password'
              className='font-mono-tabular'
              value={secret}
              onChange={(event) => setSecret(event.target.value)}
              placeholder='sk-… 留空表示不轮换密钥'
            />
          </div>
          <DialogFooter>
            <Button type='button' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button type='submit' disabled={mutation.isPending}>
              {mutation.isPending ? '保存中…' : '保存变更'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
