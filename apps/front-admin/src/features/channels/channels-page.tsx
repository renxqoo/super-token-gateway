import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { channelHealthApi, channelsApi } from '@/api'
import { ConfirmDialog } from '@gateway/console-ui/chrome/confirm-dialog'
import {
  FilterToolbar,
  type QuickViewItem,
} from '@gateway/console-ui/page/filter-toolbar'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { Button } from '@gateway/console-ui/ui/button'
import { Input } from '@gateway/console-ui/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { Plus, Search } from 'lucide-react'
import { type Channel, type ProviderPresetItem } from '@/api/channels'
import { BUILTIN_PROVIDER_PRESETS } from '@/lib/provider-presets'
import { useCurrencies } from '@/hooks/use-currencies'
import { PageLayout } from '@/components/page/page-layout'
import { ChannelDialog } from './channel-dialog'
import { ChannelKeysSheet } from './channel-keys-sheet'
import { type ChannelQuickView } from './channel-table-cells'
import { ChannelsTable } from './channels-table'
import {
  isAutoDisabledOrBroken,
  useChannelsActions,
} from './use-channels-actions'

export function ChannelsPage() {
  const { registry } = useCurrencies()
  const [search, setSearch] = useState('')
  const [quickView, setQuickView] = useState<ChannelQuickView>('all')
  const [presetFilter, setPresetFilter] = useState('ALL')
  const [statusFilter, setStatusFilter] = useState('ALL')
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<Channel | null>(null)
  const [keysChannelId, setKeysChannelId] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<Channel | null>(null)

  const channelsQuery = useQuery({
    queryKey: ['admin-channels'],
    queryFn: () => channelsApi.list(),
  })

  const presetsQuery = useQuery({
    queryKey: ['provider-presets'],
    queryFn: () => channelsApi.listPresets(),
  })

  const healthSummaryQuery = useQuery({
    queryKey: ['admin-channel-health-summary', '1h', undefined],
    queryFn: () => channelHealthApi.getSummary({ window: '1h' }),
    retry: false,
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

  const healthByChannelId = useMemo(
    () =>
      new Map(
        (healthSummaryQuery.data?.items ?? []).map((item) => [
          item.channel_id,
          item,
        ])
      ),
    [healthSummaryQuery.data]
  )

  const keysChannel = useMemo(
    () =>
      keysChannelId
        ? ((channelsQuery.data?.items ?? []).find(
            (item) => item.id === keysChannelId
          ) ?? null)
        : null,
    [channelsQuery.data?.items, keysChannelId]
  )

  const actions = useChannelsActions({
    onDeleted: () => setDeleting(null),
  })

  return (
    <PageLayout
      title='渠道与多密钥池'
      description={`统一管理上游供应商渠道（内置 ${presets.length} 个预设）、区域路由策略、软预算熔断与 AES-256-GCM 加密多密钥池。`}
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
      <QueryContent query={channelsQuery}>
        {({ items }) => {
          const enabledCount = items.filter((item) => item.enabled).length
          const autoDisabledCount = items.filter((item) =>
            isAutoDisabledOrBroken(item, healthByChannelId.get(item.id))
          ).length
          const cooledCount = items.filter(
            (item) => (healthByChannelId.get(item.id)?.keys.cooled ?? 0) > 0
          ).length
          const zdrCount = items.filter((item) =>
            Boolean(item.routing_policy.zdr)
          ).length

          const availablePresets = Array.from(
            new Set(items.map((item) => item.provider_preset))
          ).sort()

          const quickViews: QuickViewItem[] = [
            {
              key: 'all',
              label: '全部',
              count: items.length,
              tone: 'brand',
              active: quickView === 'all',
              onClick: () => setQuickView('all'),
            },
            {
              key: 'enabled',
              label: '启用中',
              count: enabledCount,
              tone: 'success',
              active: quickView === 'enabled',
              onClick: () => setQuickView('enabled'),
            },
            {
              key: 'auto_disabled',
              label: '自动熔断/停用',
              count: autoDisabledCount,
              tone: 'danger',
              active: quickView === 'auto_disabled',
              onClick: () => setQuickView('auto_disabled'),
            },
            {
              key: 'cooled',
              label: '含冷却密钥',
              count: cooledCount,
              tone: 'warning',
              active: quickView === 'cooled',
              onClick: () => setQuickView('cooled'),
            },
            {
              key: 'zdr',
              label: 'ZDR 合规',
              count: zdrCount,
              tone: 'default',
              active: quickView === 'zdr',
              onClick: () => setQuickView('zdr'),
            },
          ]

          const term = search.trim().toLowerCase()
          const filtered = items.filter((item) => {
            const health = healthByChannelId.get(item.id)
            if (quickView === 'enabled' && !item.enabled) return false
            if (
              quickView === 'auto_disabled' &&
              !isAutoDisabledOrBroken(item, health)
            ) {
              return false
            }
            if (quickView === 'cooled' && (health?.keys.cooled ?? 0) <= 0) {
              return false
            }
            if (quickView === 'zdr' && !item.routing_policy.zdr) return false
            if (
              presetFilter !== 'ALL' &&
              item.provider_preset !== presetFilter
            ) {
              return false
            }
            if (statusFilter === 'enabled' && !item.enabled) return false
            if (statusFilter === 'disabled' && item.enabled) return false
            if (statusFilter === 'zdr' && !item.routing_policy.zdr) return false
            if (
              term &&
              !(
                item.name.toLowerCase().includes(term) ||
                item.provider_preset.toLowerCase().includes(term) ||
                item.base_url.toLowerCase().includes(term) ||
                (presetLabelMap.get(item.provider_preset) ?? '')
                  .toLowerCase()
                  .includes(term)
              )
            ) {
              return false
            }
            return true
          })

          return (
            <div className='space-y-4'>
              <FilterToolbar quickViews={quickViews}>
                <div className='relative min-w-56 flex-1 sm:max-w-xs'>
                  <Search
                    aria-hidden='true'
                    className='pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-[var(--text-muted)]'
                  />
                  <Input
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder='按名称、预设或 Base URL 搜索…'
                    aria-label='搜索渠道'
                    className='h-9 bg-[var(--bg-surface)] pl-8.5 text-[12.5px]'
                  />
                </div>
                <Select value={presetFilter} onValueChange={setPresetFilter}>
                  <SelectTrigger
                    aria-label='筛选供应商预设'
                    className='h-9 w-40 bg-[var(--bg-surface)] text-[12.5px]'
                  >
                    <SelectValue placeholder='全部供应商' />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value='ALL'>全部供应商</SelectItem>
                    {availablePresets.map((preset) => (
                      <SelectItem key={preset} value={preset}>
                        {presetLabelMap.get(preset) ?? preset}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select value={statusFilter} onValueChange={setStatusFilter}>
                  <SelectTrigger
                    aria-label='筛选状态'
                    className='h-9 w-36 bg-[var(--bg-surface)] text-[12.5px]'
                  >
                    <SelectValue placeholder='全部状态' />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value='ALL'>全部状态</SelectItem>
                    <SelectItem value='enabled'>仅启用</SelectItem>
                    <SelectItem value='disabled'>仅停用</SelectItem>
                    <SelectItem value='zdr'>仅 ZDR 合规</SelectItem>
                  </SelectContent>
                </Select>
              </FilterToolbar>

              <ChannelsTable
                items={filtered}
                totalCount={items.length}
                registry={registry}
                presetLabelMap={presetLabelMap}
                healthByChannelId={healthByChannelId}
                testResults={actions.testResults}
                keysChannelId={keysChannel?.id ?? null}
                testingChannelIds={actions.testingChannelIds}
                refreshingChannelIds={actions.refreshingChannelIds}
                togglePending={actions.toggleMutation.isPending}
                onResetFilters={() => {
                  setQuickView('all')
                  setPresetFilter('ALL')
                  setStatusFilter('ALL')
                  setSearch('')
                }}
                onRefreshBalance={(id) =>
                  actions.refreshBalanceMutation.mutate(id)
                }
                onToggleChannel={(id, enabled) =>
                  actions.toggleMutation.mutate({ id, enabled })
                }
                onTestChannel={(id) => actions.testMutation.mutate(id)}
                onOpenKeys={setKeysChannelId}
                onEditChannel={(channel) => {
                  setEditing(channel)
                  setDialogOpen(true)
                }}
                onDeleteChannel={setDeleting}
              />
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

      {keysChannel ? (
        <ChannelKeysSheet
          key={keysChannel.id}
          channel={keysChannel}
          onClose={() => setKeysChannelId(null)}
        />
      ) : null}

      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => !open && setDeleting(null)}
        title='删除渠道'
        desc={`确定删除渠道「${deleting?.name ?? ''}」？关联的密钥与模型路由也将被级联移除。`}
        cancelBtnText='取消'
        confirmText='确认删除'
        destructive
        isLoading={actions.deleteMutation.isPending}
        handleConfirm={() =>
          deleting && actions.deleteMutation.mutate(deleting.id)
        }
      />
    </PageLayout>
  )
}
