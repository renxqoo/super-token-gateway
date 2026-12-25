import { type UseQueryResult } from '@tanstack/react-query'
import { atomsToDecimal } from '@gateway/console-ui/lib/money'
import { DataTableCard } from '@gateway/console-ui/page/data-table-card'
import { FilterToolbar } from '@gateway/console-ui/page/filter-toolbar'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { Switch } from '@gateway/console-ui/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import { Pencil, Trash2 } from 'lucide-react'
import { type AdminModel, type ModelRoute } from '@/api/catalog'
import { type Channel } from '@/api/channels'
import { ProviderBadge } from '@/components/display/provider-badge'
import { StatusBadge } from '@/components/display/status-badge'

export function ModelRoutesTab({
  routesQuery,
  models,
  channels,
  modelMap,
  channelMap,
  routeModelFilter,
  onRouteModelFilterChange,
  routeChannelFilter,
  onRouteChannelFilterChange,
  togglePending,
  onToggleRoute,
  onEditRoute,
  onDeleteRoute,
}: {
  routesQuery: UseQueryResult<{ items: ModelRoute[] }>
  models: readonly AdminModel[]
  channels: readonly Channel[]
  modelMap: ReadonlyMap<string, AdminModel>
  channelMap: ReadonlyMap<string, Channel>
  routeModelFilter: string
  onRouteModelFilterChange: (next: string) => void
  routeChannelFilter: string
  onRouteChannelFilterChange: (next: string) => void
  togglePending: boolean
  onToggleRoute: (id: string, enabled: boolean) => void
  onEditRoute: (route: ModelRoute) => void
  onDeleteRoute: (route: ModelRoute) => void
}) {
  return (
    <div className='space-y-4'>
      <FilterToolbar>
        <Select
          value={routeModelFilter}
          onValueChange={onRouteModelFilterChange}
        >
          <SelectTrigger
            aria-label='按模型筛选路由'
            className='h-9 w-56 bg-[var(--bg-surface)] text-[12.5px]'
          >
            <SelectValue placeholder='全部模型' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='all'>全部模型</SelectItem>
            {models.map((item) => (
              <SelectItem key={item.id} value={item.id}>
                {item.public_id}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={routeChannelFilter}
          onValueChange={onRouteChannelFilterChange}
        >
          <SelectTrigger
            aria-label='按渠道筛选路由'
            className='h-9 w-56 bg-[var(--bg-surface)] text-[12.5px]'
          >
            <SelectValue placeholder='全部渠道' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='all'>全部渠道</SelectItem>
            {channels.map((item) => (
              <SelectItem key={item.id} value={item.id}>
                {item.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </FilterToolbar>

      <QueryContent query={routesQuery}>
        {({ items }) => (
          <DataTableCard
            isEmpty={items.length === 0}
            emptyTitle='暂无模型路由映射'
            emptyDescription='点击右上角「新建路由」或「一键发现批量上架」为对外模型绑定上游渠道。'
            countLabel={`共 ${items.length} 条路由`}
          >
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>对外模型</TableHead>
                  <TableHead>目标渠道</TableHead>
                  <TableHead>上游模型 ID &amp; 策略标签</TableHead>
                  <TableHead className='text-right'>优先级 / 权重</TableHead>
                  <TableHead>启用</TableHead>
                  <TableHead className='w-px text-right'>操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((route) => {
                  const model = modelMap.get(route.model_id)
                  const channel = channelMap.get(route.channel_id)
                  const conversionMode = route.request_policy?.conversion_mode
                  const subsidy = route.fallback_subsidy_policy
                  const subsidyCap =
                    subsidy?.enabled && subsidy.max_subsidy_per_request_atoms
                      ? atomsToDecimal(
                          subsidy.max_subsidy_per_request_atoms,
                          'USD'
                        )
                      : null
                  return (
                    <TableRow key={route.id}>
                      <TableCell className='whitespace-nowrap'>
                        <div className='flex items-center gap-2'>
                          <ProviderBadge
                            provider={
                              model?.provider_family ?? channel?.provider_preset
                            }
                          />
                          <span className='font-mono-tabular font-semibold text-[var(--text-primary)]'>
                            {model?.public_id ?? route.model_id}
                          </span>
                        </div>
                      </TableCell>
                      <TableCell>
                        {channel ? (
                          <div className='flex items-center gap-2'>
                            <span className='font-medium text-[var(--text-primary)]'>
                              {channel.name}
                            </span>
                            <Badge
                              variant='outline'
                              className='font-mono-tabular text-[11px]'
                            >
                              {channel.provider_preset}
                            </Badge>
                          </div>
                        ) : (
                          <span className='font-mono-tabular text-[12px] text-[var(--text-muted)]'>
                            {route.channel_id}
                          </span>
                        )}
                      </TableCell>
                      <TableCell>
                        <div className='font-mono-tabular text-[12.5px] font-medium text-[var(--text-primary)]'>
                          {route.upstream_model_id}
                        </div>
                        <div className='mt-1 flex flex-wrap items-center gap-1.5'>
                          {conversionMode === 'strict' && (
                            <Badge
                              variant='brand'
                              className='font-mono-tabular px-1.5 py-0 text-[10.5px]'
                            >
                              strict
                            </Badge>
                          )}
                          {conversionMode === 'compat' && (
                            <Badge
                              variant='info'
                              className='font-mono-tabular px-1.5 py-0 text-[10.5px]'
                            >
                              compat
                            </Badge>
                          )}
                          {route.operations && route.operations.length > 0 && (
                            <Badge
                              variant='secondary'
                              className='font-mono-tabular px-1.5 py-0 text-[10.5px]'
                            >
                              {route.operations.join(', ')}
                            </Badge>
                          )}
                          {subsidy?.enabled && (
                            <Badge
                              variant='warning'
                              className='font-mono-tabular px-1.5 py-0 text-[10.5px]'
                            >
                              {subsidyCap
                                ? `回退补贴 ≤$${subsidyCap}`
                                : '回退补贴'}
                            </Badge>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className='font-mono-tabular text-right text-[12.5px] whitespace-nowrap text-[var(--text-secondary)]'>
                        P{route.priority} · W{route.weight}
                      </TableCell>
                      <TableCell className='whitespace-nowrap'>
                        <div className='flex items-center gap-2'>
                          <Switch
                            aria-label={`切换路由 ${route.upstream_model_id} 启用状态`}
                            checked={route.enabled}
                            disabled={togglePending}
                            onCheckedChange={(checked) =>
                              onToggleRoute(route.id, checked)
                            }
                          />
                          <StatusBadge
                            domain='enabled'
                            value={route.enabled}
                            dot
                          />
                        </div>
                      </TableCell>
                      <TableCell className='w-px text-right whitespace-nowrap'>
                        <div className='inline-flex items-center gap-1'>
                          <Button
                            type='button'
                            size='sm'
                            variant='ghost'
                            className='text-[var(--brand-text)]'
                            aria-label='编辑路由'
                            onClick={() => onEditRoute(route)}
                          >
                            <Pencil className='size-3.5' />
                            编辑
                          </Button>
                          <Button
                            type='button'
                            size='icon'
                            variant='ghost'
                            className='size-8 text-[var(--text-muted)] hover:bg-[var(--status-danger-bg)] hover:text-[var(--status-danger)]'
                            aria-label='删除路由'
                            onClick={() => onDeleteRoute(route)}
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
    </div>
  )
}
