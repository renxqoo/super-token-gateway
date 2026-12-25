import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useSearch } from '@tanstack/react-router'
import { orgsApi } from '@/api'
import { ConfirmDialog } from '@gateway/console-ui/chrome/confirm-dialog'
import { DataTableCard } from '@gateway/console-ui/page/data-table-card'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { Button } from '@gateway/console-ui/ui/button'
import { Input } from '@gateway/console-ui/ui/input'
import { Label } from '@gateway/console-ui/ui/label'
import { Switch } from '@gateway/console-ui/ui/switch'
import { Tabs, TabsList, TabsTrigger } from '@gateway/console-ui/ui/tabs'
import { Plus, Search } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminOrg } from '@/api/orgs'
import { type KeysetCursor } from '@/api/shared'
import { describeError } from '@/lib/api-error'
import { useCurrencies } from '@/hooks/use-currencies'
import { PageLayout } from '@/components/page/page-layout'
import { CreateOrgDialog } from './create-org-dialog'
import {
  CustomerDetailSheet,
  type CustomerDrawerTab,
} from './customer-detail-sheet'
import {
  EditOrgDialog,
  WalletAdjustDialog,
  WalletGrantDialog,
} from './org-dialogs'
import { OrgsTable } from './orgs-table'

export function OrgsPage() {
  const queryClient = useQueryClient()
  const rawSearch = useSearch({ strict: false }) as { q?: string }
  const urlQuery = rawSearch.q ?? ''
  const { registry } = useCurrencies()
  const [kindFilter, setKindFilter] = useState<'ALL' | 'TEAM' | 'PERSONAL'>(
    'ALL'
  )
  const [includeInternal, setIncludeInternal] = useState(false)
  const [syncedUrlQuery, setSyncedUrlQuery] = useState(urlQuery)
  const [search, setSearch] = useState(urlQuery)
  const [cursorStack, setCursorStack] = useState<(KeysetCursor | null)[]>([
    null,
  ])
  if (urlQuery !== syncedUrlQuery) {
    setSyncedUrlQuery(urlQuery)
    setSearch(urlQuery)
    setCursorStack([null])
  }
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<AdminOrg | null>(null)
  const [adjusting, setAdjusting] = useState<AdminOrg | null>(null)
  const [granting, setGranting] = useState<AdminOrg | null>(null)
  const [drawerState, setDrawerState] = useState<{
    org: AdminOrg
    tab: CustomerDrawerTab
  } | null>(null)
  const [togglingOrg, setTogglingOrg] = useState<{
    org: AdminOrg
    nextDisabled: boolean
  } | null>(null)

  const currentCursor = cursorStack[cursorStack.length - 1] ?? null
  const trimmedSearch = search.trim()

  const orgsQuery = useQuery({
    queryKey: [
      'admin-orgs',
      kindFilter,
      includeInternal,
      trimmedSearch,
      currentCursor,
    ],
    queryFn: () =>
      orgsApi.listOrgs({
        limit: 100,
        ...(kindFilter !== 'ALL' ? { kind: kindFilter } : {}),
        ...(includeInternal ? { include_internal: 'true' as const } : {}),
        ...(trimmedSearch ? { q: trimmedSearch } : {}),
        ...(currentCursor
          ? {
              before_created_at: currentCursor.before_created_at,
              before_id: currentCursor.before_id,
            }
          : {}),
      }),
  })

  const toggleMutation = useMutation({
    mutationFn: ({ id, disabled }: { id: string; disabled: boolean }) =>
      orgsApi.updateOrg(id, { disabled }),
    onSuccess: (_res, vars) => {
      const label = togglingOrg?.org.kind === 'PERSONAL' ? '个人账户' : '组织'
      toast.success(vars.disabled ? `${label}已停用` : `${label}已恢复启用`)
      setTogglingOrg(null)
      void queryClient.invalidateQueries({ queryKey: ['admin-orgs'] })
      void queryClient.invalidateQueries({ queryKey: ['admin-action-items'] })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  const highlightedOrgId =
    adjusting?.id ?? granting?.id ?? drawerState?.org.id ?? null

  return (
    <PageLayout
      title='客户与账户管理'
      description='按组织客户与个人客户分层管理多币种现金余额、归属账号、专属客户组、风控策略及成员配额；默认隐藏内部调试账户。'
      actions={
        <Button onClick={() => setCreating(true)}>
          <Plus className='size-4' aria-hidden='true' />
          <span>新增客户</span>
        </Button>
      }
    >
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <div className='flex flex-1 flex-wrap items-center gap-3'>
          <div className='relative w-full sm:w-80'>
            <Search
              className='pointer-events-none absolute inset-s-3 top-1/2 size-4 -translate-y-1/2 text-[var(--text-muted)]'
              aria-hidden='true'
            />
            <Input
              value={search}
              onChange={(event) => {
                setSearch(event.target.value)
                setCursorStack([null])
              }}
              placeholder='按客户名称、slug、UUID 或归属邮箱筛选…'
              aria-label='按客户名称、slug、UUID 或归属邮箱筛选'
              className='ps-9'
            />
          </div>

          <Tabs
            value={kindFilter}
            onValueChange={(value) => {
              setKindFilter(value as 'ALL' | 'TEAM' | 'PERSONAL')
              setCursorStack([null])
            }}
            className='gap-0'
          >
            <TabsList className='h-auto flex-wrap gap-1.5 border-0 bg-transparent p-0'>
              <TabsTrigger
                value='ALL'
                className='h-8 flex-none rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-[12.5px] font-medium text-[var(--text-secondary)] shadow-none hover:bg-[var(--bg-surface-subtle)] data-[state=active]:border-[var(--brand-border)] data-[state=active]:bg-[var(--brand-soft)] data-[state=active]:font-semibold data-[state=active]:text-[var(--brand-on-soft)] data-[state=active]:shadow-none'
              >
                全部客户
              </TabsTrigger>
              <TabsTrigger
                value='TEAM'
                className='h-8 flex-none rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-[12.5px] font-medium text-[var(--text-secondary)] shadow-none hover:bg-[var(--bg-surface-subtle)] data-[state=active]:border-[var(--brand-border)] data-[state=active]:bg-[var(--brand-soft)] data-[state=active]:font-semibold data-[state=active]:text-[var(--brand-on-soft)] data-[state=active]:shadow-none'
              >
                组织客户
              </TabsTrigger>
              <TabsTrigger
                value='PERSONAL'
                className='h-8 flex-none rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-[12.5px] font-medium text-[var(--text-secondary)] shadow-none hover:bg-[var(--bg-surface-subtle)] data-[state=active]:border-[var(--brand-border)] data-[state=active]:bg-[var(--brand-soft)] data-[state=active]:font-semibold data-[state=active]:text-[var(--brand-on-soft)] data-[state=active]:shadow-none'
              >
                个人客户
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>

        <div className='flex shrink-0 items-center gap-2.5'>
          <Switch
            id='orgs-include-internal'
            checked={includeInternal}
            onCheckedChange={(checked) => {
              setIncludeInternal(checked)
              setCursorStack([null])
            }}
          />
          <Label
            htmlFor='orgs-include-internal'
            className='cursor-pointer text-[12.5px] font-medium whitespace-nowrap text-[var(--text-secondary)]'
          >
            显示内部调试账户
          </Label>
        </div>
      </div>

      <QueryContent query={orgsQuery}>
        {({ items, next_cursor, total }) => (
          <DataTableCard
            isEmpty={items.length === 0}
            emptyTitle='暂无匹配的客户记录'
            emptyDescription={
              !includeInternal && !trimmedSearch
                ? '平台内部调试账户默认已隐藏，可开启「显示内部调试账户」查看，或点击右上角「新增客户」创建。'
                : '当前筛选条件下未找到匹配客户，请调整搜索关键词或类型筛选。'
            }
            total={total}
            hasPrev={cursorStack.length > 1}
            hasNext={Boolean(next_cursor)}
            onPrev={() =>
              setCursorStack((prev) =>
                prev.length > 1 ? prev.slice(0, -1) : prev
              )
            }
            onNext={() => {
              if (next_cursor) {
                setCursorStack((prev) => [...prev, next_cursor])
              }
            }}
          >
            <OrgsTable
              items={items}
              registry={registry}
              highlightedOrgId={highlightedOrgId}
              togglePending={toggleMutation.isPending}
              onToggle={(org, nextDisabled) =>
                setTogglingOrg({ org, nextDisabled })
              }
              onAdjust={setAdjusting}
              onGrant={setGranting}
              onOpenDrawer={(org, tab) => setDrawerState({ org, tab })}
              onEdit={setEditing}
            />
          </DataTableCard>
        )}
      </QueryContent>

      {creating && <CreateOrgDialog onClose={() => setCreating(false)} />}

      {editing && (
        <EditOrgDialog
          key={editing.id}
          org={editing}
          onClose={() => setEditing(null)}
        />
      )}

      {adjusting && (
        <WalletAdjustDialog
          key={adjusting.id}
          org={adjusting}
          onClose={() => setAdjusting(null)}
        />
      )}

      {granting && (
        <WalletGrantDialog
          key={granting.id}
          org={granting}
          onClose={() => setGranting(null)}
        />
      )}

      {drawerState && (
        <CustomerDetailSheet
          key={`${drawerState.org.id}:${drawerState.tab}`}
          org={
            orgsQuery.data?.items.find(
              (item) => item.id === drawerState.org.id
            ) ?? drawerState.org
          }
          initialTab={drawerState.tab}
          onClose={() => setDrawerState(null)}
        />
      )}

      <ConfirmDialog
        open={Boolean(togglingOrg)}
        onOpenChange={(open) => !open && setTogglingOrg(null)}
        title={
          togglingOrg?.org.kind === 'PERSONAL'
            ? togglingOrg.nextDisabled
              ? '确认停用个人账户'
              : '确认启用个人账户'
            : togglingOrg?.nextDisabled
              ? '确认停用组织'
              : '确认启用组织'
        }
        desc={
          togglingOrg
            ? (() => {
                const label =
                  togglingOrg.org.kind === 'PERSONAL' ? '个人账户' : '组织'
                return togglingOrg.nextDisabled
                  ? `确认停用${label}「${togglingOrg.org.name}」？停用后该${label}所有 API Key 推理请求将被拒绝。`
                  : `确认启用${label}「${togglingOrg.org.name}」？启用后该${label}将恢复正常推理服务。`
              })()
            : ''
        }
        cancelBtnText='取消'
        confirmText={togglingOrg?.nextDisabled ? '确认停用' : '确认启用'}
        destructive={Boolean(togglingOrg?.nextDisabled)}
        isLoading={toggleMutation.isPending}
        handleConfirm={() =>
          togglingOrg &&
          toggleMutation.mutate({
            id: togglingOrg.org.id,
            disabled: togglingOrg.nextDisabled,
          })
        }
      />
    </PageLayout>
  )
}
