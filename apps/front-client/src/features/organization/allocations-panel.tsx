import { useMemo, useState } from 'react'
import { z } from 'zod'
import { useQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { enterpriseApi } from '@/api'
import { type SettlementCurrency } from '@gateway/kernel'
import { Loader2, Plus, Users } from 'lucide-react'
import { type MemberAllocation } from '@/api/enterprise'
import { type OrgMember } from '@/api/orgs'
import {
  formatDateTime,
  isoToLocalInput,
  localInputToIso,
} from '@/lib/datetime'
import {
  atomsShare,
  atomsToDecimal,
  currencyUnitLabel,
  decimalToAtoms,
  isValidCurrencyAmount,
  resolveCurrencyMetadata,
  type CurrencyCatalog,
} from '@/lib/money'
import {
  currencyAmount,
  optionalDateTime,
  optionalText,
  uuidSchema,
} from '@/lib/validation'
import { useApiMutation } from '@/hooks/use-api-mutation'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Amount } from '@/components/display/amount'
import { ErrorAlert } from '@/components/display/error-alert'
import { StatCard } from '@/components/display/stat-card'
import { StatusBadge } from '@/components/display/status-badge'
import {
  ConfirmAction,
  FormDialog,
  SelectField,
  TextField,
} from '@/components/form'
import { QueryContent } from '@/components/page/query-content'
import { DataGrid, RowActions } from '@/components/resource-table'

function allocationStatusOf(
  allocation: MemberAllocation
): 'ACTIVE' | 'EXPIRED' | 'REVOKED' {
  if (allocation.revoked_at) return 'REVOKED'
  if (
    allocation.expires_at &&
    Date.parse(allocation.expires_at) <= Date.now()
  ) {
    return 'EXPIRED'
  }
  return 'ACTIVE'
}

function AllocationDialog({
  orgId,
  currency,
  currencies,
  members,
  existing,
  onClose,
}: {
  orgId: string
  currency: SettlementCurrency
  currencies?: CurrencyCatalog
  members: OrgMember[]
  existing?: MemberAllocation
  onClose: () => void
}) {
  const schema = useMemo(
    () =>
      z.object({
        user_id: uuidSchema,
        allocated_decimal: currencyAmount(
          '分配额度',
          currency,
          { allowZero: false },
          currencies
        ),
        expires_at: optionalDateTime,
        reason: optionalText('备注说明', 500),
      }),
    [currency, currencies]
  )
  const currencyMeta = resolveCurrencyMetadata(currency, currencies)
  const expiryInput = isoToLocalInput(existing?.expires_at ?? undefined)

  const memberOptions = useMemo(() => {
    const base = members.map((member) => ({
      value: member.user_id,
      label: member.name
        ? `${member.name}${member.email ? ` (${member.email})` : ''}`
        : member.email || member.user_id,
    }))
    if (existing && !base.some((opt) => opt.value === existing.user_id)) {
      base.unshift({
        value: existing.user_id,
        label: existing.user_name || existing.user_email || existing.user_id,
      })
    }
    return base
  }, [members, existing])

  return (
    <FormDialog
      title={existing ? '调整成员配额' : '分配成员配额'}
      description={
        existing
          ? '调整成员可用预算上限、过期时间或备注；新额度不得低于成员当前已使用金额。'
          : '为组织成员设置独立的组织预算子配额，绑定该成员的 API Key 将受此额度约束。'
      }
      schema={schema}
      defaultValues={{
        user_id: existing?.user_id ?? memberOptions[0]?.value ?? '',
        allocated_decimal: existing
          ? atomsToDecimal(existing.allocated_atoms, currency, currencies)
          : '',
        expires_at: expiryInput,
        reason: existing?.reason ?? '',
      }}
      submitText={existing ? '保存调整' : '确认分配'}
      successText={existing ? '成员配额已更新' : '成员配额已分配'}
      refresh={['client-org-allocations']}
      onSubmit={(values) => {
        const allocatedAtoms = decimalToAtoms(
          values.allocated_decimal,
          currency,
          { allowZero: false },
          currencies
        )
        if (existing) {
          return enterpriseApi.updateAllocation(orgId, existing.id, {
            allocated_atoms: allocatedAtoms,
            expires_at: values.expires_at ?? null,
            reason: values.reason ?? null,
          })
        }
        return enterpriseApi.createAllocation(orgId, {
          user_id: values.user_id,
          allocated_atoms: allocatedAtoms,
          expires_at: values.expires_at ?? null,
          reason: values.reason ?? null,
        })
      }}
      onClose={onClose}
    >
      {({ control }) => (
        <>
          <div className='full'>
            <SelectField
              control={control}
              name='user_id'
              label='目标成员'
              disabled={Boolean(existing)}
              options={memberOptions}
            />
          </div>
          <TextField
            control={control}
            name='allocated_decimal'
            label={`配额上限（${currencyUnitLabel(currency, currencies)}）`}
            placeholder={currencyMeta.kind === 'VIRTUAL' ? '5000' : '100.00'}
          />
          <TextField
            control={control}
            name='expires_at'
            label='到期时间（选填）'
            type='datetime-local'
          />
          <div className='full'>
            <TextField
              control={control}
              name='reason'
              label='分配说明（选填）'
              placeholder='例如：2026 Q1 研发预算'
            />
          </div>
        </>
      )}
    </FormDialog>
  )
}

function BatchAllocationDialog({
  orgId,
  currency,
  currencies,
  members,
  onClose,
}: {
  orgId: string
  currency: SettlementCurrency
  currencies?: CurrencyCatalog
  members: OrgMember[]
  onClose: () => void
}) {
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    members.map((member) => member.user_id)
  )
  const [amounts, setAmounts] = useState<Record<string, string>>({})
  const [bulkAmount, setBulkAmount] = useState('')
  const [expiresAt, setExpiresAt] = useState('')
  const [reason, setReason] = useState('')
  const [validationError, setValidationError] = useState<string | null>(null)
  const currencyMeta = resolveCurrencyMetadata(currency, currencies)

  const mutation = useApiMutation({
    mutationFn: (
      items: {
        user_id: string
        allocated_atoms: string
        expires_at: string | null
        reason: string | null
      }[]
    ) => enterpriseApi.batchAllocations(orgId, { items }),
    successText: '批量成员配额已保存',
    refresh: ['client-org-allocations'],
    inlineError: true,
    onDone: onClose,
  })

  function toggleMember(userId: string, checked: boolean) {
    setSelectedIds((prev) =>
      checked
        ? prev.includes(userId)
          ? prev
          : [...prev, userId]
        : prev.filter((id) => id !== userId)
    )
  }

  function applyBulkAmount() {
    const trimmed = bulkAmount.trim()
    if (!trimmed) return
    setAmounts((prev) => {
      const next = { ...prev }
      for (const userId of selectedIds) {
        next[userId] = trimmed
      }
      return next
    })
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (selectedIds.length === 0) {
      setValidationError('请至少选择一名成员')
      return
    }
    const isoExpiry = expiresAt ? localInputToIso(expiresAt) : null
    if (expiresAt && !isoExpiry) {
      setValidationError('到期时间格式不正确')
      return
    }
    const trimmedReason = reason.trim() || null
    const items: {
      user_id: string
      allocated_atoms: string
      expires_at: string | null
      reason: string | null
    }[] = []
    for (const userId of selectedIds) {
      const rawAmount = (amounts[userId] ?? '').trim()
      if (
        !rawAmount ||
        !isValidCurrencyAmount(
          rawAmount,
          currency,
          { allowZero: false },
          currencies
        )
      ) {
        const member = members.find((item) => item.user_id === userId)
        setValidationError(
          `请为成员「${member?.name || member?.email || userId}」填写有效的正数配额`
        )
        return
      }
      items.push({
        user_id: userId,
        allocated_atoms: decimalToAtoms(
          rawAmount,
          currency,
          { allowZero: false },
          currencies
        ),
        expires_at: isoExpiry ?? null,
        reason: trimmedReason,
      })
    }
    setValidationError(null)
    mutation.mutate(items)
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && !mutation.isPending && onClose()}
    >
      <DialogContent
        className='max-h-[90svh] overflow-y-auto sm:max-w-2xl'
        onInteractOutside={(event) => event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>批量分配成员配额</DialogTitle>
          <DialogDescription>
            一次性为多名成员分配或更新组织子预算配额（单位：
            {currencyUnitLabel(currency, currencies)}）。
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className='space-y-4'>
          <div className='flex flex-wrap items-end gap-2 rounded-md border bg-muted/30 p-3'>
            <div className='min-w-40 flex-1 space-y-1'>
              <Label htmlFor='batch-uniform-amount'>统一填充额度</Label>
              <Input
                id='batch-uniform-amount'
                placeholder={
                  currencyMeta.kind === 'VIRTUAL' ? '5000' : '100.00'
                }
                value={bulkAmount}
                onChange={(event) => setBulkAmount(event.target.value)}
              />
            </div>
            <Button
              type='button'
              variant='outline'
              size='sm'
              onClick={applyBulkAmount}
            >
              填入已选成员
            </Button>
          </div>

          <div className='max-h-64 space-y-2 overflow-y-auto rounded-md border p-3'>
            {members.map((member) => {
              const checked = selectedIds.includes(member.user_id)
              const label = member.name || member.email || member.user_id
              return (
                <div
                  key={member.user_id}
                  className='flex items-center justify-between gap-3 py-1'
                >
                  <label className='flex min-w-0 flex-1 items-center gap-2 text-sm'>
                    <Checkbox
                      checked={checked}
                      onCheckedChange={(value) =>
                        toggleMember(member.user_id, value === true)
                      }
                    />
                    <span className='truncate font-medium'>{label}</span>
                    {member.email && member.name && (
                      <span className='truncate text-xs text-muted-foreground'>
                        {member.email}
                      </span>
                    )}
                  </label>
                  <Input
                    aria-label={`${label} 配额`}
                    disabled={!checked}
                    className='w-36 font-mono text-xs'
                    placeholder={
                      currencyMeta.kind === 'VIRTUAL' ? '5000' : '100.00'
                    }
                    value={amounts[member.user_id] ?? ''}
                    onChange={(event) =>
                      setAmounts((prev) => ({
                        ...prev,
                        [member.user_id]: event.target.value,
                      }))
                    }
                  />
                </div>
              )
            })}
          </div>

          <div className='grid gap-3 sm:grid-cols-2'>
            <div className='space-y-1.5'>
              <Label htmlFor='batch-expires-at'>统一到期时间（选填）</Label>
              <Input
                id='batch-expires-at'
                type='datetime-local'
                value={expiresAt}
                onChange={(event) => setExpiresAt(event.target.value)}
              />
            </div>
            <div className='space-y-1.5'>
              <Label htmlFor='batch-reason'>统一说明（选填）</Label>
              <Input
                id='batch-reason'
                placeholder='例如：月度研发额度'
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
            </div>
          </div>

          {validationError && (
            <p className='text-sm text-destructive'>{validationError}</p>
          )}
          {mutation.isError && <ErrorAlert error={mutation.error} write />}

          <DialogFooter>
            <Button
              type='button'
              variant='outline'
              disabled={mutation.isPending}
              onClick={onClose}
            >
              取消
            </Button>
            <Button type='submit' disabled={mutation.isPending}>
              {mutation.isPending && <Loader2 className='animate-spin' />}
              提交批量分配
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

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

  const columns: ColumnDef<MemberAllocation>[] = [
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
        const spentBig = BigInt(row.original.spent_atoms)
        const allocBig = BigInt(row.original.allocated_atoms)
        const overspentBig =
          row.original.overspent_atoms !== undefined
            ? BigInt(row.original.overspent_atoms)
            : spentBig > allocBig
              ? spentBig - allocBig
              : 0n
        const isOverspent = overspentBig > 0n
        const rawPct =
          allocBig > 0n
            ? Number((spentBig * 1000n) / allocBig) / 10
            : atomsShare(row.original.spent_atoms, row.original.allocated_atoms)
        const barWidth = Math.min(100, rawPct)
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
  ]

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
                        {budget_summary.has_overspent_member &&
                          BigInt(
                            budget_summary.total_allocation_overspent_atoms ??
                              '0'
                          ) > 0n && (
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
          refresh={['client-org-allocations']}
          onConfirm={() => enterpriseApi.revokeAllocation(orgId, revoking.id)}
          onClose={() => setRevoking(null)}
        />
      )}
    </div>
  )
}
