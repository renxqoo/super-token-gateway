import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { catalogApi, channelsApi } from '@/api'
import { Pencil, Plus, Sparkles, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminModel, type ModelRoute } from '@/api/catalog'
import { describeError } from '@/lib/api-error'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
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
import { TagList } from '@/components/display/tag-list'
import { QueryContent } from '@/components/page/query-content'
import { TabbedPageLayout } from '@/components/page/tabbed-page-layout'
import { ModelFormDialog, RouteFormDialog } from './model-dialogs'
import { ModelOnboardingSheet } from './model-onboarding-sheet'

export function ModelsPage() {
  const queryClient = useQueryClient()
  const [modelSearch, setModelSearch] = useState('')
  const [routeModelFilter, setRouteModelFilter] = useState('all')
  const [routeChannelFilter, setRouteChannelFilter] = useState('all')

  const [modelDialogOpen, setModelDialogOpen] = useState(false)
  const [editingModel, setEditingModel] = useState<AdminModel | null>(null)
  const [deletingModel, setDeletingModel] = useState<AdminModel | null>(null)
  const [onboardingOpen, setOnboardingOpen] = useState(false)

  const [routeDialogOpen, setRouteDialogOpen] = useState(false)
  const [editingRoute, setEditingRoute] = useState<ModelRoute | null>(null)
  const [deletingRoute, setDeletingRoute] = useState<ModelRoute | null>(null)

  const modelsQuery = useQuery({
    queryKey: ['admin-models'],
    queryFn: () => catalogApi.listModels(),
  })
  const channelsQuery = useQuery({
    queryKey: ['admin-channels'],
    queryFn: () => channelsApi.list(),
  })
  const routesQuery = useQuery({
    queryKey: ['admin-routes', routeModelFilter, routeChannelFilter],
    queryFn: () =>
      catalogApi.listRoutes({
        ...(routeModelFilter !== 'all' ? { model_id: routeModelFilter } : {}),
        ...(routeChannelFilter !== 'all'
          ? { channel_id: routeChannelFilter }
          : {}),
      }),
  })

  const models = useMemo(
    () => modelsQuery.data?.items ?? [],
    [modelsQuery.data?.items]
  )
  const channels = useMemo(
    () => channelsQuery.data?.items ?? [],
    [channelsQuery.data?.items]
  )
  const modelMap = useMemo(
    () => new Map(models.map((item) => [item.id, item])),
    [models]
  )
  const channelMap = useMemo(
    () => new Map(channels.map((item) => [item.id, item])),
    [channels]
  )

  const deleteModelMutation = useMutation({
    mutationFn: (id: string) => catalogApi.deleteModel(id),
    onSuccess: () => {
      toast.success('模型已删除')
      setDeletingModel(null)
      void queryClient.invalidateQueries({ queryKey: ['admin-models'] })
      void queryClient.invalidateQueries({ queryKey: ['admin-routes'] })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  const toggleRouteMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      catalogApi.updateRoute(id, { enabled }),
    onSuccess: () => {
      toast.success('路由状态已更新')
      void queryClient.invalidateQueries({ queryKey: ['admin-routes'] })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  const deleteRouteMutation = useMutation({
    mutationFn: (id: string) => catalogApi.deleteRoute(id),
    onSuccess: () => {
      toast.success('路由已删除')
      setDeletingRoute(null)
      void queryClient.invalidateQueries({ queryKey: ['admin-routes'] })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  return (
    <>
      <TabbedPageLayout
        title='模型目录与路由'
        description='管理对外模型元数据、能力标签及模型到上游渠道的路由权重映射。'
        defaultTab='models'
        tabs={[
          {
            value: 'models',
            label: '模型目录',
            content: (
              <div className='space-y-4'>
                <div className='flex flex-wrap items-center justify-between gap-3'>
                  <Input
                    value={modelSearch}
                    onChange={(event) => setModelSearch(event.target.value)}
                    placeholder='按模型 ID 或家族搜索…'
                    className='max-w-sm'
                  />
                  <div className='flex flex-wrap items-center gap-2'>
                    <Button
                      type='button'
                      variant='outline'
                      disabled={channels.length === 0}
                      onClick={() => setOnboardingOpen(true)}
                    >
                      <Sparkles className='size-4' /> 一键发现批量上架
                    </Button>
                    <Button
                      onClick={() => {
                        setEditingModel(null)
                        setModelDialogOpen(true)
                      }}
                    >
                      <Plus className='size-4' /> 新建模型
                    </Button>
                  </div>
                </div>
                <QueryContent query={modelsQuery}>
                  {({ items }) => {
                    const term = modelSearch.trim().toLowerCase()
                    const filtered = term
                      ? items.filter(
                          (item) =>
                            item.public_id.toLowerCase().includes(term) ||
                            item.display_name.toLowerCase().includes(term) ||
                            item.provider_family.toLowerCase().includes(term)
                        )
                      : items
                    if (filtered.length === 0) {
                      return (
                        <div className='rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground'>
                          暂无模型记录，请点击「新建模型」添加。
                        </div>
                      )
                    }
                    return (
                      <div className='overflow-x-auto rounded-md border'>
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>模型 ID / 名称</TableHead>
                              <TableHead>家族</TableHead>
                              <TableHead>能力</TableHead>
                              <TableHead>上下文 / 最大输出</TableHead>
                              <TableHead>状态</TableHead>
                              <TableHead className='text-right'>操作</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {filtered.map((item) => (
                              <TableRow key={item.id}>
                                <TableCell>
                                  <div className='font-mono text-xs font-medium'>
                                    {item.public_id}
                                  </div>
                                  <div className='text-xs text-muted-foreground'>
                                    {item.display_name}
                                  </div>
                                </TableCell>
                                <TableCell>
                                  <Badge variant='secondary'>
                                    {item.provider_family}
                                  </Badge>
                                </TableCell>
                                <TableCell>
                                  <div className='space-y-1'>
                                    <TagList values={item.capabilities} />
                                    {item.allowed_operations &&
                                      item.allowed_operations.length > 0 && (
                                        <div className='text-[11px] text-muted-foreground'>
                                          操作白名单：
                                          {item.allowed_operations.join(', ')}
                                        </div>
                                      )}
                                  </div>
                                </TableCell>
                                <TableCell className='font-mono text-xs tabular-nums'>
                                  {item.context_window.toLocaleString()} /{' '}
                                  {item.max_output_tokens.toLocaleString()}
                                </TableCell>
                                <TableCell>
                                  <StatusBadge
                                    domain='enabled'
                                    value={item.enabled}
                                  />
                                </TableCell>
                                <TableCell className='text-right'>
                                  <div className='inline-flex gap-1'>
                                    <Button
                                      type='button'
                                      size='icon'
                                      variant='ghost'
                                      aria-label={`编辑模型 ${item.public_id}`}
                                      onClick={() => {
                                        setEditingModel(item)
                                        setModelDialogOpen(true)
                                      }}
                                    >
                                      <Pencil className='size-4' />
                                    </Button>
                                    <Button
                                      type='button'
                                      size='icon'
                                      variant='ghost'
                                      aria-label={`删除模型 ${item.public_id}`}
                                      onClick={() => setDeletingModel(item)}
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
              </div>
            ),
          },
          {
            value: 'routes',
            label: '模型路由',
            content: (
              <div className='space-y-4'>
                <div className='flex flex-wrap items-center justify-between gap-3'>
                  <div className='flex flex-wrap gap-2'>
                    <Select
                      value={routeModelFilter}
                      onValueChange={setRouteModelFilter}
                    >
                      <SelectTrigger className='w-52'>
                        <SelectValue placeholder='按模型筛选' />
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
                      onValueChange={setRouteChannelFilter}
                    >
                      <SelectTrigger className='w-52'>
                        <SelectValue placeholder='按渠道筛选' />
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
                  </div>
                  <Button
                    disabled={models.length === 0 || channels.length === 0}
                    onClick={() => {
                      setEditingRoute(null)
                      setRouteDialogOpen(true)
                    }}
                  >
                    <Plus className='size-4' /> 新建路由
                  </Button>
                </div>

                <QueryContent query={routesQuery}>
                  {({ items }) =>
                    items.length === 0 ? (
                      <div className='rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground'>
                        暂无路由映射。
                      </div>
                    ) : (
                      <div className='overflow-x-auto rounded-md border'>
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>对外模型</TableHead>
                              <TableHead>目标渠道</TableHead>
                              <TableHead>上游模型 ID</TableHead>
                              <TableHead>优先级 / 权重</TableHead>
                              <TableHead>启用</TableHead>
                              <TableHead className='text-right'>操作</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {items.map((route) => {
                              const model = modelMap.get(route.model_id)
                              const channel = channelMap.get(route.channel_id)
                              return (
                                <TableRow key={route.id}>
                                  <TableCell className='font-mono text-xs'>
                                    {model?.public_id ?? route.model_id}
                                  </TableCell>
                                  <TableCell>
                                    {channel ? (
                                      <span>
                                        {channel.name}{' '}
                                        <Badge
                                          variant='outline'
                                          className='text-[11px]'
                                        >
                                          {channel.provider_preset}
                                        </Badge>
                                      </span>
                                    ) : (
                                      <span className='font-mono text-xs'>
                                        {route.channel_id}
                                      </span>
                                    )}
                                  </TableCell>
                                  <TableCell className='font-mono text-xs'>
                                    <div>{route.upstream_model_id}</div>
                                    <div className='mt-1 flex flex-wrap gap-1'>
                                      {route.operations &&
                                        route.operations.length > 0 && (
                                          <Badge
                                            variant='secondary'
                                            className='text-[10px]'
                                          >
                                            操作：{route.operations.join(', ')}
                                          </Badge>
                                        )}
                                      {route.fallback_subsidy_policy
                                        ?.enabled && (
                                        <Badge
                                          variant='outline'
                                          className='border-emerald-600/30 bg-emerald-500/10 text-[10px] text-emerald-800 dark:text-emerald-300'
                                        >
                                          回退补贴
                                        </Badge>
                                      )}
                                    </div>
                                  </TableCell>
                                  <TableCell className='font-mono text-xs tabular-nums'>
                                    P{route.priority} / W{route.weight}
                                  </TableCell>
                                  <TableCell>
                                    <Switch
                                      aria-label={`切换路由 ${route.upstream_model_id} 启用状态`}
                                      checked={route.enabled}
                                      disabled={toggleRouteMutation.isPending}
                                      onCheckedChange={(checked) =>
                                        toggleRouteMutation.mutate({
                                          id: route.id,
                                          enabled: checked,
                                        })
                                      }
                                    />
                                  </TableCell>
                                  <TableCell className='text-right'>
                                    <div className='inline-flex gap-1'>
                                      <Button
                                        type='button'
                                        size='icon'
                                        variant='ghost'
                                        aria-label='编辑路由'
                                        onClick={() => {
                                          setEditingRoute(route)
                                          setRouteDialogOpen(true)
                                        }}
                                      >
                                        <Pencil className='size-4' />
                                      </Button>
                                      <Button
                                        type='button'
                                        size='icon'
                                        variant='ghost'
                                        aria-label='删除路由'
                                        onClick={() => setDeletingRoute(route)}
                                      >
                                        <Trash2 className='size-4 text-destructive' />
                                      </Button>
                                    </div>
                                  </TableCell>
                                </TableRow>
                              )
                            })}
                          </TableBody>
                        </Table>
                      </div>
                    )
                  }
                </QueryContent>
              </div>
            ),
          },
        ]}
      />

      {onboardingOpen && (
        <ModelOnboardingSheet
          open={onboardingOpen}
          onClose={() => setOnboardingOpen(false)}
          channels={channels}
        />
      )}

      {modelDialogOpen && (
        <ModelFormDialog
          key={editingModel?.id ?? 'new'}
          open={modelDialogOpen}
          onClose={() => setModelDialogOpen(false)}
          model={editingModel}
        />
      )}

      {routeDialogOpen && (
        <RouteFormDialog
          key={editingRoute?.id ?? 'new'}
          open={routeDialogOpen}
          onClose={() => setRouteDialogOpen(false)}
          route={editingRoute}
          models={models}
          channels={channels}
        />
      )}

      <ConfirmDialog
        open={Boolean(deletingModel)}
        onOpenChange={(open) => !open && setDeletingModel(null)}
        title='删除模型'
        desc={`确定删除模型「${deletingModel?.public_id ?? ''}」？关联的路由与定价版本也将受影响。`}
        cancelBtnText='取消'
        confirmText='确认删除'
        destructive
        isLoading={deleteModelMutation.isPending}
        handleConfirm={() =>
          deletingModel && deleteModelMutation.mutate(deletingModel.id)
        }
      />

      <ConfirmDialog
        open={Boolean(deletingRoute)}
        onOpenChange={(open) => !open && setDeletingRoute(null)}
        title='删除模型路由'
        desc={`确定删除指向「${deletingRoute?.upstream_model_id ?? ''}」的路由？`}
        cancelBtnText='取消'
        confirmText='确认删除'
        destructive
        isLoading={deleteRouteMutation.isPending}
        handleConfirm={() =>
          deletingRoute && deleteRouteMutation.mutate(deletingRoute.id)
        }
      />
    </>
  )
}
