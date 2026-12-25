import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { enterpriseApi } from '@/api'
import { Amount } from '@gateway/console-ui/display/amount'
import { StatCard } from '@gateway/console-ui/display/stat-card'
import { ConfirmAction } from '@gateway/console-ui/form'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { type CurrencyCatalog } from '@gateway/console-ui/lib/money'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { DataGrid, RowActions } from '@gateway/console-ui/table'
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@gateway/console-ui/ui/alert'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import { Label } from '@gateway/console-ui/ui/label'
import { Switch } from '@gateway/console-ui/ui/switch'
import { type SettlementCurrency } from '@gateway/kernel'
import { Plus, Users } from 'lucide-react'
import { type MemberAllocation } from '@/api/enterprise'
import { type OrgMember } from '@/api/orgs'
import { StatusBadge } from '@/components/display/status-badge'
import {
  allocationStatusOf,
  computeAllocationProgress,
  hasOverspentSummaryTotal,
} from './allocation-budget-math'
import { AllocationDialog, BatchAllocationDialog } from './allocation-dialogs'

export function AllocationsPanel({
  orgId,
  currency,
  currencies,
  members,
  canManage,
}: {
  orgId: string
  currency: SettlementCurrency
  currencies?: CurrencyCatalog
  members: OrgMember[]
  canManage: boolean
}) {
  const [includeRevoked, setIncludeRevoked] = useState(false)
  const [creating, setCreating] = useState(false)
  const [batching, setBatching] = useState(false)
  const [editing, setEditing] = useState<MemberAllocation | null>(null)
  const [revoking, setRevoking] = useState<MemberAllocation | null>(null)

  const query = useQuery({
    queryKey: ['client-org-allocations', orgId, includeRevoked],
    queryFn: () =>
      enterpriseApi.listAllocations(orgId, {
        include_revoked: includeRevoked ? 'true' : 'false',
      }),
  })

  const membersById = useMemo(
    () => new Map(members.map((member) => [member.user_id, member])),
    [members]
  )

  const columns = useMemo<ColumnDef<MemberAllocation>[]>(
    () => [
      {
        id: 'member',
        header: '成员',
        cell: ({ row }) => {
          const member = membersById.get(row.original.user_id)
          const name = row.original.user_name ?? member?.name
          const email = row.original.user_email ?? member?.email
          return (
            <div className='space-y-0.5'>
              <div className='font-medium'>
                {name || email || row.original.user_id}
              </div>
              {name && email && (
                <div className='text-xs text-muted-foreground'>{email}</div>
              )}
            </div>
          )
        },
      },
      {
        id: 'progress',
        header: '已用 / 分配额度',
        cell: ({ row }) => {
          const { overspentBig, isOverspent, rawPct, barWidth } =
            computeAllocationProgress(row.original)
          return (
            <div className='min-w-44 space-y-1.5'>
              <div className='flex items-center justify-between gap-2 font-mono text-xs'>
                <span>
                  <Amount
                    atoms={row.original.spent_atoms}
                    currency={row.original.currency}
                  />{' '}
                  /{' '}
                  <Amount
                    atoms={row.original.allocated_atoms}
                    currency={row.original.currency}
                  />
                </span>
                <span
                  className={
                    isOverspent
                      ? 'font-semibold text-[var(--status-danger)]'
                      : 'text-muted-foreground'
                  }
                >
                  {rawPct.toFixed(1)}%
                </span>
              </div>
              <div className='h-1.5 w-full overflow-hidden rounded-full bg-muted'>
                <div
                  className={
                    isOverspent
                      ? 'h-full bg-destructive transition-all'
                      : 'h-full bg-primary transition-all'
                  }
                  style={{ width: `${barWidth}%` }}
                />
              </div>
              {isOverspent ? (
                <Badge
                  variant='destructive'
                  data-testid={`allocation-overspent-${row.original.id}`}
                  className='font-mono text-[10px]'
                >
                  已超支 +
                  <Amount
                    atoms={overspentBig}
                    currency={row.original.currency}
                  />{' '}
                  ({rawPct.toFixed(1)}%)
                </Badge>
              ) : (
                <div className='text-[11px] text-muted-foreground'>
                  剩余{' '}
                  <Amount
                    atoms={row.original.remaining_atoms}
                    currency={row.original.currency}
                    className='font-mono'
                  />
                </div>
              )}
            </div>
          )
        },
      },
      {
        id: 'status',
        header: '状态',
        cell: ({ row }) => (
          <StatusBadge
            domain='allocationStatus'
            value={allocationStatusOf(row.original)}
          />
        ),
      },
      {
        accessorKey: 'expires_at',
        header: '到期时间',
        cell: ({ row }) =>
          row.original.expires_at
            ? formatDateTime(row.original.expires_at)
            : '永久有效',
      },
      {
        accessorKey: 'reason',
        header: '备注',
        cell: ({ row }) => row.original.reason || '—',
      },
      {
        accessorKey: 'created_at',
        header: '分配时间',
        cell: ({ row }) => formatDateTime(row.original.created_at),
      },
      {
        id: 'actions',
        cell: ({ row: { original } }) => {
          if (!canManage || original.revoked_at) return null
          return (
            <RowActions
              actions={[
                { label: '调整配额', onSelect: () => setEditing(original) },
                {
                  label: '吊销配额',
                  destructive: true,
                  onSelect: () => setRevoking(original),
                },
              ]}
            />
          )
        },
      },
    ],
    [membersById, canManage]
  )

  return (
    <div className='space-y-4'>
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <div className='flex items-center gap-2'>
          <Switch
            id='include-revoked-allocations'
            checked={includeRevoked}
            onCheckedChange={setIncludeRevoked}
          />
          <Label htmlFor='include-revoked-allocations' className='text-xs'>
            显示已吊销配额
          </Label>
        </div>
        {canManage && (
          <div className='flex flex-wrap gap-2'>
            <Button
              size='sm'
              variant='outline'
              disabled={members.length === 0}
              onClick={() => setBatching(true)}
            >
              <Users className='size-3.5' /> 批量分配
            </Button>
            <Button
              size='sm'
              disabled={members.length === 0}
              onClick={() => setCreating(true)}
            >
              <Plus className='size-3.5' /> 分配配额
            </Button>
          </div>
        )}
      </div>

      <QueryContent query={query}>
        {({ items, budget_summary }) => (
          <div className='space-y-4'>
            {budget_summary && (
              <>
                <div className='grid gap-3 sm:grid-cols-3'>
                  <StatCard
                    label='组织可用余额'
                    value={
                      <Amount
                        atoms={budget_summary.wallet_available_atoms}
                        currency={budget_summary.currency}
                      />
                    }
                    hint={
                      budget_summary.frozen_debt
                        ? '组织钱包当前欠费冻结'
                        : '现金 + 赠金 + 订阅剩余'
                    }
                  />
                  <StatCard
                    label='成员已分配总额'
                    value={
                      <Amount
                        atoms={budget_summary.total_allocated_atoms}
                        currency={budget_summary.currency}
                      />
                    }
                    hint={`${budget_summary.active_allocation_count} 位有效配额成员`}
                  />
                  <StatCard
                    label='成员配额累计已用 / 剩余'
                    value={
                      <Amount
                        atoms={budget_summary.total_allocation_spent_atoms}
                        currency={budget_summary.currency}
                      />
                    }
                    hint={
                      <span className='inline-flex flex-wrap items-center gap-1.5'>
                        <span>
                          剩余{' '}
                          <Amount
                            atoms={
                              budget_summary.total_allocation_remaining_atoms
                            }
                            currency={budget_summary.currency}
                          />
                        </span>
                        {hasOverspentSummaryTotal(budget_summary) && (
                          <Badge
                            variant='destructive'
                            className='font-mono text-[10px]'
                          >
                            累计超支 +
                            <Amount
                              atoms={
                                budget_summary.total_allocation_overspent_atoms!
                              }
                              currency={budget_summary.currency}
                            />
                          </Badge>
                        )}
                        {budget_summary.overallocated && (
                          <Badge variant='destructive' className='text-[10px]'>
                            超配预警
                          </Badge>
                        )}
                      </span>
                    }
                  />
                </div>
                {budget_summary.overallocated && (
                  <Alert variant='destructive'>
                    <AlertTitle>
                      成员子配额总剩余超过组织钱包可用余额
                    </AlertTitle>
                    <AlertDescription className='text-xs'>
                      当前所有有效成员剩余子配额总和大于组织可用余额，建议及时充值或调低成员子配额，避免成员额度未用完即因组织余额不足被拒单。
                    </AlertDescription>
                  </Alert>
                )}
              </>
            )}

            <DataGrid
              rows={items}
              columns={columns}
              getRowId={(item) => item.id}
              emptyText={
                canManage
                  ? '暂无成员子配额记录，可点击右上角为成员分配独立预算。'
                  : '当前组织暂未向你分配成员子配额。'
              }
            />
          </div>
        )}
      </QueryContent>

      {creating && (
        <AllocationDialog
          orgId={orgId}
          currency={currency}
          currencies={currencies}
          members={members}
          onClose={() => setCreating(false)}
        />
      )}

      {editing && (
        <AllocationDialog
          orgId={orgId}
          currency={currency}
          currencies={currencies}
          members={members}
          existing={editing}
          onClose={() => setEditing(null)}
        />
      )}

      {batching && (
        <BatchAllocationDialog
          orgId={orgId}
          currency={currency}
          currencies={currencies}
          members={members}
          onClose={() => setBatching(false)}
        />
      )}

      {revoking && (
        <ConfirmAction
          title='吊销成员配额'
          description={`确认吊销 ${revoking.user_name || revoking.user_email || revoking.user_id} 的当前成员子配额吗？绑定该成员的 API Key 将无法继续消耗此额度。`}
          confirmText='确认吊销'
          destructive
          successText='成员配额已吊销'
          refresh={['client-org-allocations', 'client-self-allocation-check']}
          onConfirm={() => enterpriseApi.revokeAllocation(orgId, revoking.id)}
          onClose={() => setRevoking(null)}
        />
      )}
    </div>
  )
}
