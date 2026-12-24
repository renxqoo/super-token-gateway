import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { channelsApi } from '@/api'
import { KeyRound, Plus, RotateCcw, ShieldCheck, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import {
  type Channel,
  type ChannelKey,
  type UpdateChannelKeyInput,
} from '@/api/channels'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { cn } from '@/lib/utils'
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
import { Switch } from '@/components/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { DetailSheet } from '@/components/display/detail-sheet'
import { StatusBadge } from '@/components/display/status-badge'
import { DataTableCard } from '@/components/page/data-table-card'
import { QueryContent } from '@/components/page/query-content'

type ChannelKeysSheetProps = {
  channel: Channel | null
  onClose: () => void
}

function isCoolingDown(key: ChannelKey): boolean {
  if (!key.cooldown_until) return false
  return Date.parse(key.cooldown_until) > Date.now()
}

function keyHealthStatus(key: ChannelKey): 'HEALTHY' | 'COOLDOWN' | 'DISABLED' {
  if (!key.enabled) return 'DISABLED'
  if (isCoolingDown(key)) return 'COOLDOWN'
  return 'HEALTHY'
}

function EditChannelKeyDialog({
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

export function ChannelKeysSheet({ channel, onClose }: ChannelKeysSheetProps) {
  const queryClient = useQueryClient()
  const [label, setLabel] = useState('')
  const [secret, setSecret] = useState('')
  const [weight, setWeight] = useState('100')
  const [formError, setFormError] = useState<string | null>(null)
  const [editingKey, setEditingKey] = useState<ChannelKey | null>(null)
  const [deletingKey, setDeletingKey] = useState<ChannelKey | null>(null)

  function handleClose() {
    setLabel('')
    setSecret('')
    setWeight('100')
    setFormError(null)
    setEditingKey(null)
    setDeletingKey(null)
    onClose()
  }

  const keysQuery = useQuery({
    queryKey: ['admin-channel-keys', channel?.id],
    queryFn: () => channelsApi.listKeys(channel!.id),
    enabled: Boolean(channel),
  })

  const createKeyMutation = useMutation({
    mutationFn: () => {
      const parsedWeight = Number(weight)
      if (!label.trim() || !secret.trim()) {
        throw new Error('请填写密钥标签与密钥内容')
      }
      if (!Number.isInteger(parsedWeight) || parsedWeight < 0) {
        throw new Error('权重须为非负整数')
      }
      return channelsApi.createKey(channel!.id, {
        label: label.trim(),
        secret: secret.trim(),
        weight: parsedWeight,
        enabled: true,
      })
    },
    onSuccess: () => {
      toast.success('上游密钥已加密入池')
      setLabel('')
      setSecret('')
      setWeight('100')
      setFormError(null)
      void queryClient.invalidateQueries({
        queryKey: ['admin-channel-keys', channel?.id],
      })
      void queryClient.invalidateQueries({
        queryKey: ['admin-channel-health-summary'],
      })
    },
    onError: (err) => {
      setFormError(describeError(err).message)
    },
  })

  const updateKeyMutation = useMutation({
    mutationFn: (input: {
      keyId: string
      enabled?: boolean
      clear_cooldown?: boolean
    }) =>
      channelsApi.updateKey(channel!.id, input.keyId, {
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        ...(input.clear_cooldown ? { clear_cooldown: true } : {}),
      }),
    onSuccess: (_data, variables) => {
      toast.success(
        variables.clear_cooldown ? '密钥冷却状态已重置' : '密钥状态已更新'
      )
      void queryClient.invalidateQueries({
        queryKey: ['admin-channel-keys', channel?.id],
      })
      void queryClient.invalidateQueries({
        queryKey: ['admin-channel-health-summary'],
      })
    },
    onError: (err) => {
      toast.error(describeError(err).message)
    },
  })

  const deleteKeyMutation = useMutation({
    mutationFn: (keyId: string) => channelsApi.deleteKey(channel!.id, keyId),
    onSuccess: () => {
      toast.success('密钥已删除')
      setDeletingKey(null)
      void queryClient.invalidateQueries({
        queryKey: ['admin-channel-keys', channel?.id],
      })
      void queryClient.invalidateQueries({
        queryKey: ['admin-channel-health-summary'],
      })
    },
    onError: (err) => {
      toast.error(describeError(err).message)
    },
  })

  const keyItems = keysQuery.data?.items ?? []
  const healthyCount = keyItems.filter(
    (item) => keyHealthStatus(item) === 'HEALTHY'
  ).length
  const cooledCount = keyItems.filter(
    (item) => keyHealthStatus(item) === 'COOLDOWN'
  ).length
  const descriptionText = channel
    ? keysQuery.data
      ? `共 ${keyItems.length} 把密钥 · ${healthyCount} 健康 · ${cooledCount} 冷却 · 预设 ${channel.provider_preset}`
      : `预设 ${channel.provider_preset} · 密钥经 AES-256-GCM 加密，支持加权轮询与冷却恢复`
    : undefined

  return (
    <>
      <DetailSheet
        open={Boolean(channel)}
        onClose={handleClose}
        size='md'
        title={channel ? `密钥池：${channel.name}` : '密钥池'}
        badge={
          <Badge variant='brand' className='font-mono-tabular'>
            <ShieldCheck className='size-3' />
            AES-256-GCM
          </Badge>
        }
        description={descriptionText}
        footer={
          <div className='flex w-full items-center justify-between gap-3'>
            <span className='text-[11.5px] text-[var(--text-muted)]'>
              所有密钥均在落库前经 AES-256-GCM 信封加密，仅展示末 4 位掩码
            </span>
            <Button type='button' variant='outline' onClick={handleClose}>
              完成
            </Button>
          </div>
        }
      >
        <form
          autoComplete='off'
          onSubmit={(event) => {
            event.preventDefault()
            setFormError(null)
            createKeyMutation.mutate()
          }}
          className='token-well space-y-3 p-4'
        >
          <div className='flex items-center justify-between gap-2'>
            <div className='flex items-center gap-2 text-[12.5px] font-semibold text-[var(--text-primary)]'>
              <KeyRound className='size-3.5 text-[var(--brand-text)]' />
              新增加密密钥
            </div>
            <span className='text-[11.5px] text-[var(--text-muted)]'>
              入池后明文不可回显
            </span>
          </div>
          {formError && (
            <Alert variant='destructive'>
              <AlertDescription>{formError}</AlertDescription>
            </Alert>
          )}
          <div className='grid grid-cols-1 items-end gap-2.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_74px_auto]'>
            <div className='grid min-w-0 gap-1'>
              <Label htmlFor='ck-label' className='text-[12px]'>
                标签
              </Label>
              <Input
                id='ck-label'
                autoComplete='off'
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                placeholder='us-01'
                className='h-9 bg-[var(--bg-surface)] text-[12.5px]'
                required
              />
            </div>
            <div className='grid min-w-0 gap-1'>
              <Label htmlFor='ck-secret' className='text-[12px]'>
                上游密钥（Secret）
              </Label>
              <Input
                id='ck-secret'
                type='password'
                autoComplete='new-password'
                value={secret}
                onChange={(event) => setSecret(event.target.value)}
                placeholder='sk-…'
                className='font-mono-tabular h-9 bg-[var(--bg-surface)] text-[12.5px]'
                required
              />
            </div>
            <div className='grid min-w-0 gap-1'>
              <Label htmlFor='ck-weight' className='text-[12px]'>
                权重
              </Label>
              <Input
                id='ck-weight'
                type='number'
                value={weight}
                onChange={(event) => setWeight(event.target.value)}
                className='font-mono-tabular h-9 bg-[var(--bg-surface)] text-[12.5px]'
              />
            </div>
            <Button
              type='submit'
              size='default'
              className='shrink-0'
              disabled={createKeyMutation.isPending}
            >
              <Plus className='size-3.5' />
              {createKeyMutation.isPending ? '添加中' : '添加密钥'}
            </Button>
          </div>
        </form>

        <QueryContent query={keysQuery}>
          {({ items }) => (
            <DataTableCard
              isEmpty={items.length === 0}
              emptyTitle='当前渠道尚未配置密钥'
              emptyDescription='请在上方新增加密密钥表单中添加首个上游 API Key。'
            >
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>标签 / 掩码</TableHead>
                    <TableHead>健康与冷却</TableHead>
                    <TableHead>权重 / 启用</TableHead>
                    <TableHead className='w-px text-right'>操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((item) => {
                    const cooling = isCoolingDown(item)
                    const needsReset =
                      cooling ||
                      item.consecutive_failures > 0 ||
                      Boolean(item.last_error_code)
                    return (
                      <TableRow
                        key={item.id}
                        className={cn(
                          cooling && 'bg-[var(--status-warning-bg)]/45'
                        )}
                      >
                        <TableCell>
                          <div className='font-semibold text-[var(--text-primary)]'>
                            {item.label}
                          </div>
                          <div className='font-mono-tabular mt-0.5 text-[11.5px] text-[var(--text-muted)]'>
                            {item.secret_hint}
                          </div>
                        </TableCell>
                        <TableCell className='space-y-1'>
                          <StatusBadge
                            domain='keyHealth'
                            value={keyHealthStatus(item)}
                            dot
                          />
                          {cooling && (
                            <div className='font-mono-tabular text-[11px] text-[var(--status-warning)]'>
                              冷却至 {formatDateTime(item.cooldown_until)}
                            </div>
                          )}
                          {(item.consecutive_failures > 0 ||
                            item.last_error_code) && (
                            <div className='flex flex-wrap items-center gap-1 text-[11px] text-[var(--text-muted)]'>
                              <span>
                                连续失败 {item.consecutive_failures} 次
                              </span>
                              {item.last_error_code && (
                                <Badge
                                  variant='outline'
                                  className='font-mono-tabular px-1.5 py-0 text-[10px]'
                                >
                                  {item.last_error_code}
                                </Badge>
                              )}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className='whitespace-nowrap'>
                          <div className='flex items-center gap-2'>
                            <span className='font-mono-tabular text-[12px] font-medium text-[var(--text-primary)]'>
                              W{item.weight}
                            </span>
                            <Switch
                              aria-label={`切换密钥 ${item.label} 启用状态`}
                              checked={item.enabled}
                              disabled={updateKeyMutation.isPending}
                              onCheckedChange={(checked) =>
                                updateKeyMutation.mutate({
                                  keyId: item.id,
                                  enabled: checked,
                                })
                              }
                            />
                          </div>
                        </TableCell>
                        <TableCell className='w-px text-right whitespace-nowrap'>
                          <div className='inline-flex items-center gap-1'>
                            {needsReset && (
                              <Button
                                type='button'
                                size='sm'
                                variant='soft'
                                disabled={updateKeyMutation.isPending}
                                onClick={() =>
                                  updateKeyMutation.mutate({
                                    keyId: item.id,
                                    clear_cooldown: true,
                                  })
                                }
                              >
                                <RotateCcw className='size-3.5' />
                                重置冷却
                              </Button>
                            )}
                            <Button
                              type='button'
                              size='sm'
                              variant='ghost'
                              onClick={() => setEditingKey(item)}
                            >
                              轮换
                            </Button>
                            <Button
                              type='button'
                              size='icon'
                              variant='ghost'
                              className='size-8 text-[var(--text-muted)] hover:bg-[var(--status-danger-bg)] hover:text-[var(--status-danger)]'
                              aria-label={`删除密钥 ${item.label}`}
                              disabled={deleteKeyMutation.isPending}
                              onClick={() => setDeletingKey(item)}
                            >
                              <Trash2 className='size-4' />
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </DataTableCard>
          )}
        </QueryContent>
      </DetailSheet>

      {channel && editingKey ? (
        <EditChannelKeyDialog
          key={editingKey.id}
          channelId={channel.id}
          channelKey={editingKey}
          onClose={() => setEditingKey(null)}
        />
      ) : null}

      <ConfirmDialog
        open={Boolean(deletingKey)}
        onOpenChange={(open) => !open && setDeletingKey(null)}
        title='删除渠道密钥'
        desc={`确认删除密钥「${deletingKey?.label ?? ''}」（${deletingKey?.secret_hint ?? ''}）？删除后将立即从该渠道密钥池移除且不可恢复。`}
        cancelBtnText='取消'
        confirmText='确认删除'
        destructive
        isLoading={deleteKeyMutation.isPending}
        handleConfirm={() =>
          deletingKey && deleteKeyMutation.mutate(deletingKey.id)
        }
      />
    </>
  )
}
