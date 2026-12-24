import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { opsApi } from '@/api'
import {
  AlertTriangle,
  ArrowUpRight,
  Ban,
  Layers,
  Pencil,
  Plus,
} from 'lucide-react'
import { toast } from 'sonner'
import {
  type AdminMemberAllocation,
  type AdminOrg,
  type AdminOrgMember,
} from '@/api/ops'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { formatCurrencyAtoms } from '@/lib/money'
import { cn } from '@/lib/utils'
import { useCurrencies } from '@/hooks/use-currencies'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { Amount } from '@/components/display/amount'
import { DetailSheet } from '@/components/display/detail-sheet'
import { ProgressBar } from '@/components/display/progress-bar'
import { StatusBadge } from '@/components/display/status-badge'
import { EmptyState } from '@/components/page/empty-state'
import { QueryContent } from '@/components/page/query-content'
import {
  EditAllocationDialog,
  OrgAllocationForms,
} from './org-allocation-forms'
import {
  computeAllocationUsage,
  formatBudgetAvailableBreakdown,
  parseAtomsBigInt,
} from './org-balance-helpers'
import { OrgMembersPanel } from './org-members-panel'
import {
  OrgOverviewPanel,
  OrgUsageAndInvoicesPanel,
} from './org-overview-panel'
import { OrgRiskControlPanel } from './org-risk-control-panel'

export type CustomerDrawerTab =
  'allocations' | 'members' | 'overview' | 'usage' | 'risk'

function resolveInitialTab(
  org: AdminOrg | null,
  initialTab?: CustomerDrawerTab
): CustomerDrawerTab {
  if (org?.kind !== 'TEAM') {
    if (initialTab === 'usage' || initialTab === 'risk') return initialTab
    return 'overview'
  }
  return initialTab ?? 'allocations'
}

function computeOverallocatedDelta(
  remainingAtoms: string,
  availableAtoms: string
): string | null {
  try {
    const diff = BigInt(remainingAtoms) - BigInt(availableAtoms)
    return diff > 0n ? diff.toString() : null
  } catch {
    return null
  }
}

function memberRoleVariant(role: AdminOrgMember['role']) {
  if (role === 'OWNER') return 'brand' as const
  if (role === 'ADMIN') return 'info' as const
  return 'secondary' as const
}

export function CustomerDetailSheet({
  org,
  initialTab,
  onClose,
}: {
  org: AdminOrg | null
  initialTab?: CustomerDrawerTab
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const { registry } = useCurrencies()
  const isTeam = org?.kind === 'TEAM'
  const [activeTab, setActiveTab] = useState<CustomerDrawerTab>(() =>
    resolveInitialTab(org, initialTab)
  )
  const [includeRevoked, setIncludeRevoked] = useState(false)
  const [formPanel, setFormPanel] = useState<
    'none' | 'single' | 'batch' | null
  >(null)
  const [editing, setEditing] = useState<AdminMemberAllocation | null>(null)
  const [revoking, setRevoking] = useState<AdminMemberAllocation | null>(null)

  const membersQuery = useQuery({
    queryKey: ['admin-org-members', org?.id],
    queryFn: () => opsApi.listOrgMembers(org!.id),
    enabled: Boolean(org) && isTeam,
  })

  const allocationsQuery = useQuery({
    queryKey: ['admin-org-allocations', org?.id, includeRevoked],
    queryFn: () =>
      opsApi.listOrgAllocations(org!.id, {
        include_revoked: includeRevoked ? 'true' : 'false',
      }),
    enabled: Boolean(org) && isTeam && activeTab === 'allocations',
  })

  const members = useMemo(
    () => membersQuery.data?.items ?? [],
    [membersQuery.data?.items]
  )
  const memberByUserId = useMemo(
    () => new Map(members.map((member) => [member.user_id, member])),
    [members]
  )
  const allocationCount =
    allocationsQuery.data?.items.length ?? org?.active_allocation_count

  const invalidate = () => {
    if (!org) return
    void queryClient.invalidateQueries({
      queryKey: ['admin-org-allocations', org.id],
    })
    void queryClient.invalidateQueries({
      queryKey: ['admin-org-members', org.id],
    })
    void queryClient.invalidateQueries({
      queryKey: ['admin-org-detail', org.id],
    })
    void queryClient.invalidateQueries({ queryKey: ['admin-orgs'] })
  }

  const revokeMutation = useMutation({
    mutationFn: (allocationId: string) =>
      opsApi.revokeOrgAllocation(org!.id, allocationId),
    onSuccess: () => {
      toast.success('成员子配额已吊销')
      setRevoking(null)
      invalidate()
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  return (
    <>
      <Tabs
        value={activeTab}
        onValueChange={(value) => setActiveTab(value as CustomerDrawerTab)}
        className='gap-0'
      >
        <DetailSheet
          open={Boolean(org)}
          onClose={onClose}
          size='xl'
          title={
            isTeam
              ? `组织管理：${org?.name ?? ''}`
              : `个人账户：${org?.name ?? ''}`
          }
          description={
            isTeam
              ? '统一管理成员子配额、成员权限、组织开票资料、用量发票与风控白名单。'
              : '查看个人账户余额、赠金、开票资料、用量发票、告警与风控白名单。'
          }
          copyableId={org?.id}
          badge={
            org ? (
              <div className='flex flex-wrap items-center gap-1.5'>
                <StatusBadge domain='orgKind' value={org.kind} />
                <StatusBadge
                  domain='currency'
                  value={org.settlement_currency}
                />
                {org.is_internal && <Badge variant='secondary'>内部调试</Badge>}
                {org.customer_group_id && (
                  <Badge variant='secondary' className='font-mono-tabular'>
                    组: {org.customer_group_id}
                  </Badge>
                )}
              </div>
            ) : undefined
          }
          headerActions={
            org ? (
              <div className='flex flex-wrap items-center gap-2'>
                <Button
                  asChild
                  size='sm'
                  variant='outline'
                  className='h-7 text-[12px]'
                >
                  <Link
                    to='/request-logs'
                    search={{ organization_id: org.id }}
                    onClick={onClose}
                  >
                    <span>查看请求日志</span>
                    <ArrowUpRight className='size-3.5' aria-hidden='true' />
                  </Link>
                </Button>
                <Button
                  asChild
                  size='sm'
                  variant='outline'
                  className='h-7 text-[12px]'
                >
                  <Link
                    to='/api-keys'
                    search={{ organization_id: org.id }}
                    onClick={onClose}
                  >
                    <span>查看 API Keys</span>
                    <ArrowUpRight className='size-3.5' aria-hidden='true' />
                  </Link>
                </Button>
              </div>
            ) : undefined
          }
          tabs={
            org ? (
              <TabsList
                variant='underline'
                className='overflow-x-auto border-b-0'
              >
                {isTeam && (
                  <TabsTrigger value='allocations'>
                    <span>成员配额</span>
                    {allocationCount !== undefined && (
                      <span
                        className={cn(
                          'font-mono-tabular rounded-full px-1.5 py-0.5 text-[11px] leading-none',
                          activeTab === 'allocations'
                            ? 'bg-[var(--brand-soft)] text-[var(--brand-on-soft)]'
                            : 'bg-[var(--bg-surface-muted)] text-[var(--text-secondary)]'
                        )}
                      >
                        {allocationCount}
                      </span>
                    )}
                  </TabsTrigger>
                )}
                {isTeam && (
                  <TabsTrigger value='members'>
                    <span>成员与权限</span>
                    <span
                      className={cn(
                        'font-mono-tabular rounded-full px-1.5 py-0.5 text-[11px] leading-none',
                        activeTab === 'members'
                          ? 'bg-[var(--brand-soft)] text-[var(--brand-on-soft)]'
                          : 'bg-[var(--bg-surface-muted)] text-[var(--text-secondary)]'
                      )}
                    >
                      {members.length}
                    </span>
                  </TabsTrigger>
                )}
                <TabsTrigger value='overview'>
                  {isTeam ? '组织概览与资料' : '账户概览与资料'}
                </TabsTrigger>
                <TabsTrigger value='usage'>
                  {isTeam ? '成员用量与发票' : '用量与发票'}
                </TabsTrigger>
                <TabsTrigger value='risk'>风控与白名单</TabsTrigger>
              </TabsList>
            ) : undefined
          }
        >
          {org && (
            <>
              {isTeam && (
                <TabsContent value='allocations' className='mt-0 space-y-5'>
                  <QueryContent query={allocationsQuery}>
                    {({ items, budget_summary }) => {
                      const effectivePanel =
                        formPanel ?? (items.length === 0 ? 'single' : 'none')
                      const overallocatedDelta =
                        budget_summary && budget_summary.overallocated
                          ? computeOverallocatedDelta(
                              budget_summary.total_allocation_remaining_atoms,
                              budget_summary.wallet_available_atoms
                            )
                          : null
                      const totalOverspentAtoms = budget_summary
                        ? parseAtomsBigInt(
                            budget_summary.total_allocation_overspent_atoms
                          )
                        : 0n
                      const derivedOverspentAtoms = items.reduce(
                        (sum, item) =>
                          item.revoked_at
                            ? sum
                            : sum +
                              parseAtomsBigInt(
                                computeAllocationUsage({
                                  allocatedAtoms: item.allocated_atoms,
                                  spentAtoms: item.spent_atoms,
                                  overspentAtoms: item.overspent_atoms,
                                }).overspentAtoms
                              ),
                        0n
                      )
                      const effectiveTotalOverspent =
                        totalOverspentAtoms > 0n
                          ? totalOverspentAtoms
                          : derivedOverspentAtoms
                      const hasOverspentMember =
                        Boolean(budget_summary?.has_overspent_member) ||
                        effectiveTotalOverspent > 0n

                      return (
                        <div className='space-y-5'>
                          {hasOverspentMember && (
                            <Alert variant='destructive'>
                              <AlertTriangle className='size-4' />
                              <AlertTitle>存在成员子配额超支</AlertTitle>
                              <AlertDescription className='text-[12px]'>
                                当前存在成员实际消费超出已分配配额上限
                                {effectiveTotalOverspent > 0n
                                  ? `（合计已超支 +${formatCurrencyAtoms(
                                      effectiveTotalOverspent,
                                      budget_summary?.currency ??
                                        org.settlement_currency,
                                      { registry }
                                    )}）`
                                  : ''}
                                ，请核查并发结算流水并及时调整成员配额。
                              </AlertDescription>
                            </Alert>
                          )}

                          {budget_summary && (
                            <div className='grid grid-cols-1 items-stretch gap-3.5 sm:grid-cols-3'>
                              <div className='token-well flex flex-col justify-between gap-2 p-4'>
                                <div className='text-[12px] font-medium text-[var(--text-muted)]'>
                                  组织可用余额
                                </div>
                                <div className='font-mono-tabular text-[22px] leading-tight font-bold tracking-tight text-[var(--text-primary)]'>
                                  <Amount
                                    atoms={
                                      budget_summary.wallet_available_atoms
                                    }
                                    currency={budget_summary.currency}
                                    registry={registry}
                                  />
                                </div>
                                <div className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
                                  {formatBudgetAvailableBreakdown(
                                    budget_summary,
                                    registry
                                  )}
                                </div>
                              </div>

                              <div className='token-well flex flex-col justify-between gap-2 p-4'>
                                <div className='text-[12px] font-medium text-[var(--text-muted)]'>
                                  成员已分配总额
                                </div>
                                <div className='font-mono-tabular text-[22px] leading-tight font-bold tracking-tight text-[var(--text-primary)]'>
                                  <Amount
                                    atoms={budget_summary.total_allocated_atoms}
                                    currency={budget_summary.currency}
                                    registry={registry}
                                  />
                                </div>
                                <div className='text-[11.5px] text-[var(--text-muted)]'>
                                  {budget_summary.active_allocation_count}{' '}
                                  位有效配额成员
                                </div>
                              </div>

                              <div
                                className={cn(
                                  'flex flex-col justify-between gap-2 rounded-xl border p-4',
                                  budget_summary.overallocated
                                    ? 'border-[var(--status-warning-border)] bg-[var(--status-warning-bg)]'
                                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)]'
                                )}
                              >
                                <div className='flex items-center justify-between gap-2'>
                                  <span
                                    className={cn(
                                      'text-[12px] font-medium',
                                      budget_summary.overallocated
                                        ? 'text-[var(--status-warning)]'
                                        : 'text-[var(--text-muted)]'
                                    )}
                                  >
                                    成员剩余配额总和
                                  </span>
                                  {budget_summary.overallocated && (
                                    <Badge
                                      variant='warning'
                                      className='px-1.5 py-0 text-[11px]'
                                    >
                                      超配预警
                                    </Badge>
                                  )}
                                </div>
                                <div className='font-mono-tabular text-[22px] leading-tight font-bold tracking-tight text-[var(--text-primary)]'>
                                  <Amount
                                    atoms={
                                      budget_summary.total_allocation_remaining_atoms
                                    }
                                    currency={budget_summary.currency}
                                    registry={registry}
                                  />
                                </div>
                                <div
                                  className={cn(
                                    'font-mono-tabular text-[11.5px]',
                                    budget_summary.overallocated
                                      ? 'text-[var(--status-warning)]'
                                      : 'text-[var(--text-muted)]'
                                  )}
                                >
                                  {budget_summary.overallocated &&
                                  overallocatedDelta ? (
                                    <span>
                                      超出可用余额{' '}
                                      <Amount
                                        atoms={overallocatedDelta}
                                        currency={budget_summary.currency}
                                        registry={registry}
                                      />
                                    </span>
                                  ) : budget_summary.overallocated ? (
                                    '成员剩余配额总和超出可用余额'
                                  ) : (
                                    '组织预算余额充足'
                                  )}
                                </div>
                              </div>
                            </div>
                          )}

                          <div className='flex flex-wrap items-center justify-between gap-3'>
                            <div className='flex items-center gap-2.5'>
                              <Switch
                                id='alloc-show-revoked'
                                checked={includeRevoked}
                                onCheckedChange={setIncludeRevoked}
                              />
                              <Label
                                htmlFor='alloc-show-revoked'
                                className='cursor-pointer text-[13px] font-medium text-[var(--text-secondary)]'
                              >
                                显示已吊销
                              </Label>
                            </div>

                            <div className='flex items-center gap-2'>
                              <Button
                                type='button'
                                size='sm'
                                variant={
                                  effectivePanel === 'batch'
                                    ? 'soft'
                                    : 'outline'
                                }
                                onClick={() =>
                                  setFormPanel(
                                    effectivePanel === 'batch'
                                      ? 'none'
                                      : 'batch'
                                  )
                                }
                              >
                                <Layers
                                  className='size-3.5'
                                  aria-hidden='true'
                                />
                                <span>批量分配</span>
                              </Button>
                              <Button
                                type='button'
                                size='sm'
                                variant={
                                  effectivePanel === 'single'
                                    ? 'secondary'
                                    : 'default'
                                }
                                onClick={() =>
                                  setFormPanel(
                                    effectivePanel === 'single'
                                      ? 'none'
                                      : 'single'
                                  )
                                }
                              >
                                <Plus className='size-3.5' aria-hidden='true' />
                                <span>新增 / 覆盖配额</span>
                              </Button>
                            </div>
                          </div>

                          {effectivePanel !== 'none' && (
                            <OrgAllocationForms
                              org={org}
                              members={members}
                              mode={effectivePanel}
                              onClose={() => setFormPanel('none')}
                              onMutated={() => {
                                setFormPanel('none')
                                invalidate()
                              }}
                            />
                          )}

                          {items.length === 0 ? (
                            <EmptyState
                              title='暂无成员子配额记录'
                              description='可通过上方表单或「新增 / 覆盖配额」为组织成员分配独立消费上限。'
                            />
                          ) : (
                            <div className='token-card overflow-hidden'>
                              <Table>
                                <TableHeader>
                                  <TableRow>
                                    <TableHead>成员</TableHead>
                                    <TableHead>配额 / 已用 / 剩余</TableHead>
                                    <TableHead>到期 / 状态</TableHead>
                                    <TableHead className='w-px text-right'>
                                      操作
                                    </TableHead>
                                  </TableRow>
                                </TableHeader>
                                <TableBody>
                                  {items.map((item) => {
                                    const revoked = Boolean(item.revoked_at)
                                    const member = memberByUserId.get(
                                      item.user_id
                                    )
                                    const usage = computeAllocationUsage({
                                      allocatedAtoms: item.allocated_atoms,
                                      spentAtoms: item.spent_atoms,
                                      overspentAtoms: item.overspent_atoms,
                                    })
                                    const barTone =
                                      usage.isOverspent || usage.percent >= 95
                                        ? 'danger'
                                        : usage.percent >= 75
                                          ? 'warning'
                                          : 'brand'
                                    return (
                                      <TableRow
                                        key={item.id}
                                        className='h-[68px]'
                                      >
                                        <TableCell>
                                          <div className='flex flex-wrap items-center gap-1.5'>
                                            <span className='font-semibold text-[var(--text-primary)]'>
                                              {item.user_name ??
                                                item.user_email ??
                                                '成员'}
                                            </span>
                                            {member && (
                                              <Badge
                                                variant={memberRoleVariant(
                                                  member.role
                                                )}
                                                className='font-mono-tabular px-1.5 py-0 text-[10.5px]'
                                              >
                                                {member.role}
                                              </Badge>
                                            )}
                                          </div>
                                          <div className='font-mono-tabular mt-0.5 text-[11.5px] text-[var(--text-muted)]'>
                                            {item.user_email ?? item.user_id}
                                          </div>
                                          {item.reason && (
                                            <div className='mt-0.5 text-[11px] text-[var(--text-muted)]'>
                                              {item.reason}
                                            </div>
                                          )}
                                        </TableCell>
                                        <TableCell className='min-w-[240px]'>
                                          <ProgressBar
                                            percent={usage.percent}
                                            tone={barTone}
                                            ariaLabel={`成员配额使用率 ${usage.percent.toFixed(1)}%`}
                                            topLeft={
                                              <Amount
                                                atoms={item.allocated_atoms}
                                                currency={item.currency}
                                                registry={registry}
                                              />
                                            }
                                            topRight={
                                              usage.isOverspent ? (
                                                <Badge
                                                  variant='destructive'
                                                  className='font-mono-tabular px-1.5 py-0 text-[11px]'
                                                >
                                                  已超支 +
                                                  {formatCurrencyAtoms(
                                                    usage.overspentAtoms,
                                                    item.currency,
                                                    { registry }
                                                  )}{' '}
                                                  ({usage.percent.toFixed(1)}%)
                                                </Badge>
                                              ) : (
                                                <span
                                                  className={cn(
                                                    usage.percent >= 95
                                                      ? 'text-[var(--status-danger)]'
                                                      : usage.percent >= 75
                                                        ? 'text-[var(--status-warning)]'
                                                        : undefined
                                                  )}
                                                >
                                                  余{' '}
                                                  <Amount
                                                    atoms={item.remaining_atoms}
                                                    currency={item.currency}
                                                    registry={registry}
                                                  />
                                                </span>
                                              )
                                            }
                                            bottomLabel={
                                              <span
                                                className={cn(
                                                  usage.isOverspent &&
                                                    'font-medium text-[var(--status-danger)]'
                                                )}
                                              >
                                                已用{' '}
                                                <Amount
                                                  atoms={item.spent_atoms}
                                                  currency={item.currency}
                                                  registry={registry}
                                                />{' '}
                                                ({usage.percent.toFixed(1)}%)
                                              </span>
                                            }
                                          />
                                        </TableCell>
                                        <TableCell className='whitespace-nowrap'>
                                          <div className='font-mono-tabular text-[12px] text-[var(--text-secondary)]'>
                                            {item.expires_at
                                              ? formatDateTime(item.expires_at)
                                              : '永不过期'}
                                          </div>
                                          <div className='mt-1'>
                                            {revoked ? (
                                              <span className='inline-flex items-center gap-1 text-[11.5px] font-semibold text-[var(--status-danger)]'>
                                                <span
                                                  aria-hidden='true'
                                                  className='size-1.5 rounded-full bg-[var(--status-danger)]'
                                                />
                                                <span>已吊销</span>
                                              </span>
                                            ) : (
                                              <span className='inline-flex items-center gap-1 text-[11.5px] font-semibold text-[var(--status-success)]'>
                                                <span
                                                  aria-hidden='true'
                                                  className='size-1.5 rounded-full bg-[var(--status-success)]'
                                                />
                                                <span>生效中</span>
                                              </span>
                                            )}
                                          </div>
                                        </TableCell>
                                        <TableCell className='w-px text-right whitespace-nowrap'>
                                          {!revoked && (
                                            <div className='inline-flex items-center justify-end gap-1'>
                                              <Button
                                                type='button'
                                                size='sm'
                                                variant='ghost'
                                                aria-label='编辑配额'
                                                onClick={() => setEditing(item)}
                                                className='hover-brand-soft h-7 px-2.5 text-[var(--brand-text)] hover:text-[var(--brand-text)]'
                                              >
                                                <Pencil
                                                  className='size-3.5'
                                                  aria-hidden='true'
                                                />
                                                <span>编辑配额</span>
                                              </Button>
                                              <Button
                                                type='button'
                                                size='icon'
                                                variant='ghost'
                                                aria-label='吊销配额'
                                                onClick={() =>
                                                  setRevoking(item)
                                                }
                                                className='hover-danger-bg size-7 text-[var(--status-danger)] hover:text-[var(--status-danger)]'
                                              >
                                                <Ban
                                                  className='size-3.5'
                                                  aria-hidden='true'
                                                />
                                              </Button>
                                            </div>
                                          )}
                                        </TableCell>
                                      </TableRow>
                                    )
                                  })}
                                </TableBody>
                              </Table>
                              <div className='font-mono-tabular border-t border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-4 py-2.5 text-[12px] text-[var(--text-muted)]'>
                                共 {items.length} 条成员配额
                              </div>
                            </div>
                          )}
                        </div>
                      )
                    }}
                  </QueryContent>
                </TabsContent>
              )}

              {isTeam && (
                <TabsContent value='members' className='mt-0'>
                  <QueryContent query={membersQuery}>
                    {({ items, org_level_api_key_count }) => (
                      <OrgMembersPanel
                        org={org}
                        members={items}
                        orgLevelApiKeyCount={org_level_api_key_count ?? 0}
                        onNavigateClose={onClose}
                      />
                    )}
                  </QueryContent>
                </TabsContent>
              )}

              <TabsContent value='overview' className='mt-0'>
                <OrgOverviewPanel org={org} onNavigateClose={onClose} />
              </TabsContent>

              <TabsContent value='usage' className='mt-0'>
                <OrgUsageAndInvoicesPanel org={org} />
              </TabsContent>

              <TabsContent value='risk' className='mt-0'>
                <OrgRiskControlPanel key={org.id} org={org} />
              </TabsContent>
            </>
          )}
        </DetailSheet>
      </Tabs>

      {org && isTeam && editing && (
        <EditAllocationDialog
          key={editing.id}
          org={org}
          allocation={editing}
          onClose={() => setEditing(null)}
        />
      )}

      <ConfirmDialog
        open={Boolean(revoking)}
        onOpenChange={(open) => !open && setRevoking(null)}
        title='吊销成员子配额'
        desc={`确定吊销成员 ${revoking?.user_email ?? revoking?.user_id ?? ''} 的子预算配额？`}
        cancelBtnText='取消'
        confirmText='确认吊销'
        destructive
        isLoading={revokeMutation.isPending}
        handleConfirm={() => revoking && revokeMutation.mutate(revoking.id)}
      />
    </>
  )
}
