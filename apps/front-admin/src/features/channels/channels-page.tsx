import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { channelsApi } from '@/api'
import { KeyRound, Pencil, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { type Channel, type ProviderPresetItem } from '@/api/channels'
import { describeError } from '@/lib/api-error'
import { formatBpsMultiplier, formatCurrencyAtoms } from '@/lib/money'
import { BUILTIN_PROVIDER_PRESETS } from '@/lib/provider-presets'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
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
import { StatusBadge } from '@/components/display/status-badge'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { ChannelDialog } from './channel-dialog'
import { ChannelKeysSheet } from './channel-keys-sheet'

export function ChannelsPage() {
  const queryClient = useQueryClient()
  const [search, setSearch] = useState('')
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<Channel | null>(null)
  const [keysChannel, setKeysChannel] = useState<Channel | null>(null)
  const [deleting, setDeleting] = useState<Channel | null>(null)

  const channelsQuery = useQuery({
    queryKey: ['admin-channels'],
    queryFn: () => channelsApi.list(),
  })

  const presetsQuery = useQuery({
    queryKey: ['provider-presets'],
    queryFn: () => channelsApi.listPresets(),
  })

  const presets: readonly ProviderPresetItem[] = useMemo(() => {
    if (presetsQuery.data?.items && presetsQuery.data.items.length > 0) {
      return presetsQuery.data.items
    }
    return BUILTIN_PROVIDER_PRESETS
  }, [presetsQuery.data])

  const presetLabelMap = useMemo(
    () => new Map(presets.map((item) => [item.key, item.display_name])),
    [presets]
  )

  const toggleMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      channelsApi.update(id, { enabled }),
    onSuccess: () => {
      toast.success('渠道状态已更新')
      void queryClient.invalidateQueries({ queryKey: ['admin-channels'] })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  const deleteMutation = useMutation({
    mutationFn: (id: string) => channelsApi.remove(id),
    onSuccess: () => {
      toast.success('渠道已删除')
      setDeleting(null)
      void queryClient.invalidateQueries({ queryKey: ['admin-channels'] })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  return (
    <PageLayout
      title='渠道与多密钥池'
      description={`管理上游供应商渠道（内置 ${presets.length} 个预设）、成本倍率、软预算与加密多密钥池。`}
      actions={
        <Button
          onClick={() => {
            setEditing(null)
            setDialogOpen(true)
          }}
        >
          <Plus className='size-4' /> 新建渠道
        </Button>
      }
    >
      <div className='flex flex-wrap items-center gap-3'>
        <Input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder='按名称、预设或 Base URL 筛选…'
          className='max-w-sm'
        />
      </div>

      <QueryContent query={channelsQuery}>
        {({ items }) => {
          const term = search.trim().toLowerCase()
          const filtered = term
            ? items.filter(
                (item) =>
                  item.name.toLowerCase().includes(term) ||
                  item.provider_preset.toLowerCase().includes(term) ||
                  item.base_url.toLowerCase().includes(term)
              )
            : items

          if (filtered.length === 0) {
            return (
              <div className='rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground'>
                暂无匹配的渠道，点击右上角「新建渠道」开始接入上游供应商。
              </div>
            )
          }

          return (
            <div className='overflow-x-auto rounded-md border'>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>渠道名称 / 地址</TableHead>
                    <TableHead>供应商预设</TableHead>
                    <TableHead>策略与倍率</TableHead>
                    <TableHead>软预算</TableHead>
                    <TableHead>优先级 / 权重</TableHead>
                    <TableHead>状态</TableHead>
                    <TableHead className='text-right'>操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filtered.map((channel) => (
                    <TableRow key={channel.id}>
                      <TableCell>
                        <div className='font-medium'>{channel.name}</div>
                        <div className='max-w-xs truncate font-mono text-xs text-muted-foreground'>
                          {channel.base_url}
                        </div>
                        {channel.auto_disabled_reason && (
                          <Badge
                            variant='destructive'
                            className='mt-1 text-[11px]'
                          >
                            自动停用：{channel.auto_disabled_reason}
                          </Badge>
                        )}
                      </TableCell>
                      <TableCell>
                        <Badge variant='secondary'>
                          {presetLabelMap.get(channel.provider_preset) ??
                            channel.provider_preset}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <div className='flex flex-wrap items-center gap-1'>
                          <Badge
                            variant='outline'
                            className='font-mono text-xs'
                          >
                            {formatBpsMultiplier(channel.cost_multiplier_bps)}
                          </Badge>
                          {channel.routing_policy.zdr && (
                            <Badge variant='outline' className='text-xs'>
                              ZDR
                            </Badge>
                          )}
                          {channel.routing_policy.region && (
                            <Badge variant='outline' className='text-xs'>
                              {channel.routing_policy.region}
                            </Badge>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className='text-sm tabular-nums'>
                        {channel.soft_budget_usd_atoms ? (
                          <span>
                            {formatCurrencyAtoms(
                              channel.soft_budget_usd_atoms,
                              'USD'
                            )}{' '}
                            <span className='text-xs text-muted-foreground'>
                              /
                              {channel.soft_budget_window === 'DAILY'
                                ? '日'
                                : '月'}
                            </span>
                          </span>
                        ) : (
                          <span className='text-muted-foreground'>不限</span>
                        )}
                      </TableCell>
                      <TableCell className='font-mono text-xs tabular-nums'>
                        P{channel.priority} / W{channel.weight}
                      </TableCell>
                      <TableCell>
                        <div className='flex items-center gap-2'>
                          <Switch
                            aria-label={`切换渠道 ${channel.name} 启用状态`}
                            checked={channel.enabled}
                            disabled={toggleMutation.isPending}
                            onCheckedChange={(checked) =>
                              toggleMutation.mutate({
                                id: channel.id,
                                enabled: checked,
                              })
                            }
                          />
                          <StatusBadge
                            domain='enabled'
                            value={channel.enabled}
                          />
                        </div>
                      </TableCell>
                      <TableCell className='text-right'>
                        <div className='inline-flex items-center gap-1'>
                          <Button
                            type='button'
                            size='sm'
                            variant='outline'
                            onClick={() => setKeysChannel(channel)}
                          >
                            <KeyRound className='size-3.5' /> 密钥池
                          </Button>
                          <Button
                            type='button'
                            size='icon'
                            variant='ghost'
                            aria-label={`编辑渠道 ${channel.name}`}
                            onClick={() => {
                              setEditing(channel)
                              setDialogOpen(true)
                            }}
                          >
                            <Pencil className='size-4' />
                          </Button>
                          <Button
                            type='button'
                            size='icon'
                            variant='ghost'
                            aria-label={`删除渠道 ${channel.name}`}
                            onClick={() => setDeleting(channel)}
                          >
                            <Trash2 className='size-4 text-destructive' />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )
        }}
      </QueryContent>

      {dialogOpen && (
        <ChannelDialog
          key={editing?.id ?? 'new'}
          open={dialogOpen}
          onClose={() => setDialogOpen(false)}
          channel={editing}
          presets={presets}
        />
      )}

      <ChannelKeysSheet
        channel={keysChannel}
        onClose={() => setKeysChannel(null)}
      />

      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => !open && setDeleting(null)}
        title='删除渠道'
        desc={`确定删除渠道「${deleting?.name ?? ''}」？关联的密钥与模型路由也将被级联移除。`}
        cancelBtnText='取消'
        confirmText='确认删除'
        destructive
        isLoading={deleteMutation.isPending}
        handleConfirm={() => deleting && deleteMutation.mutate(deleting.id)}
      />
    </PageLayout>
  )
}
