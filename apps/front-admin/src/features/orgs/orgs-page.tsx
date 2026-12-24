import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useSearch } from '@tanstack/react-router'
import { opsApi } from '@/api'
import {
  FileText,
  Gift,
  Pencil,
  Plus,
  Scale,
  Search,
  Users,
} from 'lucide-react'
import { toast } from 'sonner'
import { type AdminOrg } from '@/api/ops'
import { type KeysetCursor } from '@/api/shared'
import { describeError } from '@/lib/api-error'
import { useCurrencies } from '@/hooks/use-currencies'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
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
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { StatusBadge } from '@/components/display/status-badge'
import { DataTableCard } from '@/components/page/data-table-card'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { CreateOrgDialog } from './create-org-dialog'
import {
  CustomerDetailSheet,
  type CustomerDrawerTab,
} from './customer-detail-sheet'
import {
  formatOrgListBalanceBreakdown,
  resolveOrgAvailableAtoms,
} from './org-balance-helpers'
import {
  EditOrgDialog,
  WalletAdjustDialog,
  WalletGrantDialog,
} from './org-dialogs'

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
      opsApi.listOrgs({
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
      opsApi.updateOrg(id, { disabled }),
    onSuccess: (_res, vars) => {
      const label = togglingOrg?.org.kind === 'PERSONAL' ? '个人账户' : '组织'
      toast.success(vars.disabled ? `${label}已停用` : `${label}已恢复启用`)
      setTogglingOrg(null)
      void queryClient.invalidateQueries({ queryKey: ['admin-orgs'] })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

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
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>客户 / 类型与客户组</TableHead>
                  <TableHead>结算币种</TableHead>
                  <TableHead className='text-right'>可用余额 / 状态</TableHead>
                  <TableHead className='text-right'>最低阈值 / 并发</TableHead>
                  <TableHead className='text-center'>启停</TableHead>
                  <TableHead className='w-px text-right'>操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((org) => {
                  const isHighlighted =
                    adjusting?.id === org.id ||
                    granting?.id === org.id ||
                    drawerState?.org.id === org.id
                  return (
                    <TableRow
                      key={org.id}
                      data-state={isHighlighted ? 'selected' : undefined}
                      className='h-16'
                    >
                      <TableCell>
                        <div className='flex flex-wrap items-center gap-1.5'>
                          <span className='font-semibold text-[var(--text-primary)]'>
                            {org.name}
                          </span>
                          <StatusBadge domain='orgKind' value={org.kind} />
                          {org.is_internal && (
                            <Badge variant='secondary'>内部调试</Badge>
                          )}
                          {org.customer_group_id && (
                            <Badge
                              variant='outline'
                              className='font-mono-tabular'
                            >
                              组:{org.customer_group_id}
                            </Badge>
                          )}
                        </div>
                        <div className='mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-[var(--text-muted)]'>
                          {org.owner_email && (
                            <>
                              <span className='text-[var(--text-secondary)]'>
                                {org.kind === 'PERSONAL' ? '归属' : 'Owner'}：
                                {org.owner_email}
                                {org.owner_name ? `（${org.owner_name}）` : ''}
                              </span>
                              <span aria-hidden='true'>·</span>
                            </>
                          )}
                          <span className='font-mono-tabular'>{org.slug}</span>
                          <span aria-hidden='true'>·</span>
                          <CopyableText value={org.id} />
                          {org.kind === 'TEAM' &&
                            org.member_count !== undefined && (
                              <>
                                <span aria-hidden='true'>·</span>
                                <span className='font-mono-tabular'>
                                  成员 {org.member_count} · 配额{' '}
                                  {org.active_allocation_count ?? 0}
                                </span>
                              </>
                            )}
                        </div>
                      </TableCell>
                      <TableCell>
                        <StatusBadge
                          domain='currency'
                          value={org.settlement_currency}
                        />
                      </TableCell>
                      <TableCell className='text-right whitespace-nowrap'>
                        <div
                          className={
                            org.frozen_debt
                              ? 'font-semibold text-[var(--status-danger)]'
                              : 'font-semibold text-[var(--text-primary)]'
                          }
                        >
                          <Amount
                            atoms={resolveOrgAvailableAtoms(org)}
                            currency={org.settlement_currency}
                            registry={registry}
                          />
                        </div>
                        {(() => {
                          const breakdown = formatOrgListBalanceBreakdown(
                            org,
                            registry
                          )
                          return breakdown ? (
                            <div className='font-mono-tabular mt-0.5 text-[11px] text-[var(--text-muted)]'>
                              {breakdown}
                            </div>
                          ) : null
                        })()}
                        <div className='mt-0.5 flex justify-end'>
                          {org.frozen_debt ? (
                            <Badge
                              variant='destructive'
                              className='gap-1 px-2 py-0 text-[11px]'
                            >
                              <span
                                aria-hidden='true'
                                className='size-1.5 rounded-full bg-[var(--status-danger)]'
                              />
                              <span>欠费冻结</span>
                            </Badge>
                          ) : org.disabled ? (
                            <span className='text-[11.5px] font-medium text-[var(--text-muted)]'>
                              已停用
                            </span>
                          ) : (
                            <span className='text-[11.5px] font-medium text-[var(--status-success)]'>
                              正常可用
                            </span>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className='font-mono-tabular text-right text-[12.5px] whitespace-nowrap'>
                        <div className='text-[var(--text-secondary)]'>
                          <Amount
                            atoms={org.min_balance_atoms}
                            currency={org.settlement_currency}
                            registry={registry}
                          />
                        </div>
                        <div className='mt-0.5 text-[11.5px] text-[var(--text-muted)]'>
                          {org.max_concurrency} 并发
                        </div>
                      </TableCell>
                      <TableCell className='text-center'>
                        <div className='inline-flex items-center justify-center'>
                          <Switch
                            aria-label={
                              org.kind === 'PERSONAL'
                                ? `切换个人账户 ${org.name} 启用状态`
                                : `切换组织 ${org.name} 启用状态`
                            }
                            checked={!org.disabled}
                            disabled={toggleMutation.isPending}
                            onCheckedChange={(enabled) =>
                              setTogglingOrg({
                                org,
                                nextDisabled: !enabled,
                              })
                            }
                          />
                        </div>
                      </TableCell>
                      <TableCell className='w-px text-right whitespace-nowrap'>
                        <div className='inline-flex items-center justify-end gap-1'>
                          <Button
                            type='button'
                            size='sm'
                            variant='outline'
                            onClick={() => setAdjusting(org)}
                          >
                            <Scale className='size-3.5' aria-hidden='true' />
                            <span>调账</span>
                          </Button>
                          <Button
                            type='button'
                            size='sm'
                            variant='ghost'
                            onClick={() => setGranting(org)}
                          >
                            <Gift className='size-3.5' aria-hidden='true' />
                            <span>赠金</span>
                          </Button>
                          {org.kind === 'TEAM' ? (
                            <Button
                              type='button'
                              size='sm'
                              variant='soft'
                              onClick={() =>
                                setDrawerState({ org, tab: 'allocations' })
                              }
                            >
                              <Users className='size-3.5' aria-hidden='true' />
                              <span>成员配额</span>
                            </Button>
                          ) : (
                            <Button
                              type='button'
                              size='sm'
                              variant='soft'
                              onClick={() =>
                                setDrawerState({ org, tab: 'overview' })
                              }
                            >
                              <FileText
                                className='size-3.5'
                                aria-hidden='true'
                              />
                              <span>账户详情</span>
                            </Button>
                          )}
                          <Button
                            type='button'
                            size='icon'
                            variant='ghost'
                            aria-label={
                              org.kind === 'PERSONAL'
                                ? `编辑个人账户 ${org.name}`
                                : `编辑组织 ${org.name}`
                            }
                            onClick={() => setEditing(org)}
                            className='size-8'
                          >
                            <Pencil className='size-3.5' aria-hidden='true' />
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
