import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useSearch } from '@tanstack/react-router'
import { catalogApi, channelsApi } from '@/api'
import { ConfirmDialog } from '@gateway/console-ui/chrome/confirm-dialog'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import { Plus, Sparkles } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminModel, type ModelRoute } from '@/api/catalog'
import { describeError } from '@/lib/api-error'
import { TabbedPageLayout } from '@/components/page/tabbed-page-layout'
import { ModelFormDialog, RouteFormDialog } from './model-dialogs'
import { ModelOnboardingSheet } from './model-onboarding-sheet'
import { ModelRoutesTab } from './model-routes-tab'
import { ModelsCatalogTab } from './models-catalog-tab'

export function ModelsPage() {
  const queryClient = useQueryClient()
  const rawSearch = useSearch({ strict: false }) as { tab?: string; q?: string }
  const isRoutesTab = rawSearch.tab === 'routes'
  const urlQuery = rawSearch.q ?? ''

  const [syncedUrlQuery, setSyncedUrlQuery] = useState(urlQuery)
  const [modelSearch, setModelSearch] = useState(urlQuery)
  if (urlQuery !== syncedUrlQuery) {
    setSyncedUrlQuery(urlQuery)
    setModelSearch(urlQuery)
  }
  const [familyFilter, setFamilyFilter] = useState('ALL')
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
  const routesCount = routesQuery.data?.items.length ?? 0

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
      void queryClient.invalidateQueries({
        queryKey: ['admin-pricing-versions'],
      })
      void queryClient.invalidateQueries({
        queryKey: ['admin-pricing-overrides'],
      })
      void queryClient.invalidateQueries({
        queryKey: ['admin-channel-health-summary'],
      })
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
        title='模型与路由'
        description='管理对外公开模型目录、操作白名单、上下文窗口与上游渠道多路路由。'
        defaultTab='models'
        actions={
          <>
            <Button
              type='button'
              variant={onboardingOpen ? 'soft' : 'outline'}
              disabled={channels.length === 0}
              onClick={() => setOnboardingOpen(true)}
            >
              <Sparkles className='size-4 text-[var(--brand-text)]' />
              一键发现批量上架
            </Button>
            {isRoutesTab ? (
              <Button
                disabled={models.length === 0 || channels.length === 0}
                onClick={() => {
                  setEditingRoute(null)
                  setRouteDialogOpen(true)
                }}
              >
                <Plus className='size-4' /> 新建路由
              </Button>
            ) : (
              <Button
                onClick={() => {
                  setEditingModel(null)
                  setModelDialogOpen(true)
                }}
              >
                <Plus className='size-4' /> 新建模型
              </Button>
            )}
          </>
        }
        tabs={[
          {
            value: 'models',
            label: '模型目录',
            badge: (
              <Badge
                variant={!isRoutesTab ? 'brand' : 'secondary'}
                className='font-mono-tabular px-1.5 py-0 text-[11px]'
              >
                {models.length}
              </Badge>
            ),
            content: (
              <ModelsCatalogTab
                modelsQuery={modelsQuery}
                familyFilter={familyFilter}
                onFamilyFilterChange={setFamilyFilter}
                modelSearch={modelSearch}
                onModelSearchChange={setModelSearch}
                editingModelId={
                  modelDialogOpen ? (editingModel?.id ?? null) : null
                }
                onEditModel={(item) => {
                  setEditingModel(item)
                  setModelDialogOpen(true)
                }}
                onDeleteModel={setDeletingModel}
              />
            ),
          },
          {
            value: 'routes',
            label: '模型路由',
            badge: (
              <Badge
                variant={isRoutesTab ? 'brand' : 'secondary'}
                className='font-mono-tabular px-1.5 py-0 text-[11px]'
              >
                {routesCount}
              </Badge>
            ),
            content: (
              <ModelRoutesTab
                routesQuery={routesQuery}
                models={models}
                channels={channels}
                modelMap={modelMap}
                channelMap={channelMap}
                routeModelFilter={routeModelFilter}
                onRouteModelFilterChange={setRouteModelFilter}
                routeChannelFilter={routeChannelFilter}
                onRouteChannelFilterChange={setRouteChannelFilter}
                togglePending={toggleRouteMutation.isPending}
                onToggleRoute={(id, enabled) =>
                  toggleRouteMutation.mutate({ id, enabled })
                }
                onEditRoute={(route) => {
                  setEditingRoute(route)
                  setRouteDialogOpen(true)
                }}
                onDeleteRoute={setDeletingRoute}
              />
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
