import { useMemo, useState } from 'react'
import { type UseQueryResult } from '@tanstack/react-query'
import { Amount } from '@gateway/console-ui/display/amount'
import { ProgressBar } from '@gateway/console-ui/display/progress-bar'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import {
  formatCurrencyAtoms,
  type CurrencyRegistry,
} from '@gateway/console-ui/lib/money'
import { cn } from '@gateway/console-ui/lib/utils'
import { EmptyState } from '@gateway/console-ui/page/empty-state'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import { Label } from '@gateway/console-ui/ui/label'
import { Switch } from '@gateway/console-ui/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import { Ban, Layers, Pencil, Plus } from 'lucide-react'
import {
  type AdminOrgBudgetSummary,
  type AdminMemberAllocation,
  type AdminOrg,
  type AdminOrgMember,
} from '@/api/ops'
import { OrgAllocationForms } from './org-allocation-forms'
import { OrgAllocationsSummary } from './org-allocations-summary'
import { computeAllocationUsage } from './org-balance-helpers'

function memberRoleVariant(role: AdminOrgMember['role']) {
  if (role === 'OWNER') return 'brand' as const
  if (role === 'ADMIN') return 'info' as const
  return 'secondary' as const
}

type OrgAllocationsQueryData = {
  items: AdminMemberAllocation[]
  budget_summary?: AdminOrgBudgetSummary | null
}

export function OrgAllocationsTab({
  org,
  members,
  allocationsQuery,
  includeRevoked,
  registry,
  onIncludeRevokedChange,
  onEdit,
  onRevoke,
  onMutated,
}: {
  org: AdminOrg
  members: AdminOrgMember[]
  allocationsQuery: UseQueryResult<OrgAllocationsQueryData, Error>
  includeRevoked: boolean
  registry: CurrencyRegistry
  onIncludeRevokedChange: (checked: boolean) => void
  onEdit: (allocation: AdminMemberAllocation) => void
  onRevoke: (allocation: AdminMemberAllocation) => void
  onMutated: () => void
}) {
  const [formPanel, setFormPanel] = useState<
    'none' | 'single' | 'batch' | null
  >(null)

  const memberByUserId = useMemo(
    () => new Map(members.map((member) => [member.user_id, member])),
    [members]
  )

  return (
    <QueryContent query={allocationsQuery}>
      {({ items, budget_summary }) => {
        const effectivePanel =
          formPanel ?? (items.length === 0 ? 'single' : 'none')

        return (
          <div className='space-y-5'>
            <OrgAllocationsSummary
              org={org}
              items={items}
              budgetSummary={budget_summary}
              registry={registry}
            />

            <div className='flex flex-wrap items-center justify-between gap-3'>
              <div className='flex items-center gap-2.5'>
                <Switch
                  id='alloc-show-revoked'
                  checked={includeRevoked}
                  onCheckedChange={onIncludeRevokedChange}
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
                  variant={effectivePanel === 'batch' ? 'soft' : 'outline'}
                  onClick={() =>
                    setFormPanel(effectivePanel === 'batch' ? 'none' : 'batch')
                  }
                >
                  <Layers className='size-3.5' aria-hidden='true' />
                  <span>批量分配</span>
                </Button>
                <Button
                  type='button'
                  size='sm'
                  variant={
                    effectivePanel === 'single' ? 'secondary' : 'default'
                  }
                  onClick={() =>
                    setFormPanel(
                      effectivePanel === 'single' ? 'none' : 'single'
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
                  onMutated()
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
                      <TableHead className='w-px text-right'>操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {items.map((item) => {
                      const revoked = Boolean(item.revoked_at)
                      const member = memberByUserId.get(item.user_id)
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
                        <TableRow key={item.id} className='h-[68px]'>
                          <TableCell>
                            <div className='flex flex-wrap items-center gap-1.5'>
                              <span className='font-semibold text-[var(--text-primary)]'>
                                {item.user_name ?? item.user_email ?? '成员'}
                              </span>
                              {member && (
                                <Badge
                                  variant={memberRoleVariant(member.role)}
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
                                  onClick={() => onEdit(item)}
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
                                  onClick={() => onRevoke(item)}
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
  )
}
