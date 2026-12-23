import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { opsApi } from '@/api'
import { Ban, Layers, Pencil, Plus } from 'lucide-react'
import { toast } from 'sonner'
import {
  type AdminMemberAllocation,
  type AdminOrg,
  type UpsertMemberAllocationInput,
} from '@/api/ops'
import { describeError } from '@/lib/api-error'
import {
  formatDateTime,
  isoToLocalInput,
  localInputToIso,
} from '@/lib/datetime'
import {
  atomsToDecimal,
  currencyUnitLabel,
  decimalToAtoms,
  isValidCurrencyAmount,
} from '@/lib/money'
import { uuidSchema } from '@/lib/validation'
import { useCurrencies } from '@/hooks/use-currencies'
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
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
import { StatCard } from '@/components/display/stat-card'
import { QueryContent } from '@/components/page/query-content'
import { OrgMembersPanel } from './org-members-panel'
import {
  OrgOverviewPanel,
  OrgUsageAndInvoicesPanel,
} from './org-overview-panel'
import { OrgRiskControlPanel } from './org-risk-control-panel'

function EditAllocationDialog({
  org,
  allocation,
  onClose,
}: {
  org: AdminOrg
  allocation: AdminMemberAllocation
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const { registry } = useCurrencies()
  const [amount, setAmount] = useState(
    atomsToDecimal(allocation.allocated_atoms, org.settlement_currency, {
      registry,
    })
  )
  const [expiresAt, setExpiresAt] = useState(
    isoToLocalInput(allocation.expires_at ?? undefined)
  )
  const [reason, setReason] = useState(allocation.reason ?? '')
  const [error, setError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: () => {
      if (
        !isValidCurrencyAmount(amount, org.settlement_currency, { registry })
      ) {
        throw new Error(`配额金额无效（正数 ${org.settlement_currency}）`)
      }
      const expiresIso = expiresAt
        ? localInputToIso(expiresAt, allocation.expires_at)
        : null
      if (expiresAt && !expiresIso) throw new Error('过期时间格式无效')
      return opsApi.updateOrgAllocation(org.id, allocation.id, {
        allocated_atoms: decimalToAtoms(amount, org.settlement_currency, {
          registry,
        }),
        expires_at: expiresIso ?? null,
        reason: reason.trim() ? reason.trim() : null,
      })
    },
    onSuccess: () => {
      toast.success('成员子配额已更新')
      void queryClient.invalidateQueries({
        queryKey: ['admin-org-allocations', org.id],
      })
      void queryClient.invalidateQueries({
        queryKey: ['admin-org-members', org.id],
      })
      onClose()
    },
    onError: (err) => setError(describeError(err).message),
  })

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='sm:max-w-md'>
        <DialogHeader>
          <DialogTitle>编辑成员配额</DialogTitle>
          <DialogDescription>
            成员：{allocation.user_email ?? allocation.user_id}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            setError(null)
            mutation.mutate()
          }}
          className='space-y-4'
        >
          {error && (
            <Alert variant='destructive'>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div className='grid gap-1.5'>
            <Label htmlFor='edit-alloc-amt'>
              配额上限（{currencyUnitLabel(org.settlement_currency, registry)}）
            </Label>
            <Input
              id='edit-alloc-amt'
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              required
            />
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='edit-alloc-exp'>到期时间（可选）</Label>
            <Input
              id='edit-alloc-exp'
              type='datetime-local'
              value={expiresAt}
              onChange={(event) => setExpiresAt(event.target.value)}
            />
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='edit-alloc-reason'>备注原因</Label>
            <Input
              id='edit-alloc-reason'
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </div>
          <DialogFooter>
            <Button type='button' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button type='submit' disabled={mutation.isPending}>
              {mutation.isPending ? '保存中…' : '保存'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function OrgAllocationsSheet({
  org,
  onClose,
}: {
  org: AdminOrg | null
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const { registry } = useCurrencies()
  const [includeRevoked, setIncludeRevoked] = useState(false)
  const [selectedUserId, setSelectedUserId] = useState('')
  const [amount, setAmount] = useState('')
  const [expiresAt, setExpiresAt] = useState('')
  const [reason, setReason] = useState('')
  const [batchOpen, setBatchOpen] = useState(false)
  const [batchSelectedIds, setBatchSelectedIds] = useState<string[]>([])
  const [batchAmount, setBatchAmount] = useState('')
  const [batchReason, setBatchReason] = useState('')
  const [editing, setEditing] = useState<AdminMemberAllocation | null>(null)
  const [revoking, setRevoking] = useState<AdminMemberAllocation | null>(null)
  const [error, setError] = useState<string | null>(null)

  const membersQuery = useQuery({
    queryKey: ['admin-org-members', org?.id],
    queryFn: () => opsApi.listOrgMembers(org!.id),
    enabled: Boolean(org),
  })

  const allocationsQuery = useQuery({
    queryKey: ['admin-org-allocations', org?.id, includeRevoked],
    queryFn: () =>
      opsApi.listOrgAllocations(org!.id, {
        include_revoked: includeRevoked ? 'true' : 'false',
      }),
    enabled: Boolean(org),
  })

  const members = membersQuery.data?.items ?? []
  const effectiveUserId = selectedUserId || members[0]?.user_id || ''
  const isTeam = org?.kind === 'TEAM'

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

  const upsertMutation = useMutation({
    mutationFn: () => {
      if (!org) throw new Error('未选择组织')
      if (!uuidSchema.safeParse(effectiveUserId).success) {
        throw new Error('请选择目标组织成员')
      }
      if (
        !isValidCurrencyAmount(amount, org.settlement_currency, { registry })
      ) {
        throw new Error(`配额金额无效（正数 ${org.settlement_currency}）`)
      }
      const expiresIso = expiresAt ? localInputToIso(expiresAt) : null
      if (expiresAt && !expiresIso) throw new Error('过期时间格式无效')
      return opsApi.upsertOrgAllocation(org.id, {
        user_id: effectiveUserId,
        allocated_atoms: decimalToAtoms(amount, org.settlement_currency, {
          registry,
        }),
        expires_at: expiresIso ?? null,
        reason: reason.trim() ? reason.trim() : null,
      })
    },
    onSuccess: () => {
      toast.success('成员子配额已分配')
      setAmount('')
      setExpiresAt('')
      setReason('')
      setError(null)
      invalidate()
    },
    onError: (err) => setError(describeError(err).message),
  })

  const batchMutation = useMutation({
    mutationFn: () => {
      if (!org) throw new Error('未选择组织')
      if (batchSelectedIds.length === 0) {
        throw new Error('请至少勾选一名成员')
      }
      if (
        !isValidCurrencyAmount(batchAmount, org.settlement_currency, {
          registry,
        })
      ) {
        throw new Error(`统一配额金额无效（正数 ${org.settlement_currency}）`)
      }
      const atoms = decimalToAtoms(batchAmount, org.settlement_currency, {
        registry,
      })
      const items: UpsertMemberAllocationInput[] = batchSelectedIds.map(
        (uid) => ({
          user_id: uid,
          allocated_atoms: atoms,
          ...(batchReason.trim() ? { reason: batchReason.trim() } : {}),
        })
      )
      return opsApi.batchUpsertOrgAllocations(org.id, { items })
    },
    onSuccess: ({ data }) => {
      toast.success(`已批量分配 ${data.items.length} 条成员配额`)
      setBatchAmount('')
      setBatchReason('')
      setBatchSelectedIds([])
      setBatchOpen(false)
      setError(null)
      invalidate()
    },
    onError: (err) => setError(describeError(err).message),
  })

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
      <Sheet open={Boolean(org)} onOpenChange={(next) => !next && onClose()}>
        <SheetContent className='w-full overflow-y-auto sm:max-w-4xl'>
          <SheetHeader>
            <SheetTitle>企业管理：{org?.name ?? ''}</SheetTitle>
            <SheetDescription>
              结算币种：{org?.settlement_currency ?? 'USD'}
              {org?.customer_group_id
                ? ` · 客户组：${org.customer_group_id}`
                : ''}
              {' · '}
              统一管理成员权限、暂停/恢复、成员子配额、开票资料与用量发票。
            </SheetDescription>
          </SheetHeader>
          {org && (
            <div className='px-4 pb-6'>
              <Tabs defaultValue='allocations' className='space-y-4'>
                <TabsList className='h-auto flex-wrap'>
                  <TabsTrigger value='allocations'>成员配额</TabsTrigger>
                  <TabsTrigger value='members'>
                    成员与权限 ({members.length})
                  </TabsTrigger>
                  <TabsTrigger value='overview'>企业概览与资料</TabsTrigger>
                  <TabsTrigger value='risk'>访问控制与限流</TabsTrigger>
                  <TabsTrigger value='usage'>成员用量与发票</TabsTrigger>
                </TabsList>

                <TabsContent value='allocations' className='space-y-5'>
                  {!isTeam && (
                    <Alert>
                      <AlertTitle>个人空间不支持成员子配额</AlertTitle>
                      <AlertDescription className='text-xs'>
                        仅团队/企业组织（TEAM）支持按成员分配独立预算子配额。
                      </AlertDescription>
                    </Alert>
                  )}

                  {error && (
                    <Alert variant='destructive'>
                      <AlertDescription>{error}</AlertDescription>
                    </Alert>
                  )}

                  {isTeam && (
                    <form
                      onSubmit={(event) => {
                        event.preventDefault()
                        setError(null)
                        upsertMutation.mutate()
                      }}
                      className='space-y-3 rounded-md border p-3'
                    >
                      <div className='flex items-center justify-between'>
                        <h3 className='text-sm font-medium'>
                          新增 / 覆盖成员配额
                        </h3>
                        <Button
                          type='button'
                          size='sm'
                          variant='outline'
                          onClick={() => {
                            setBatchOpen((prev) => {
                              const next = !prev
                              if (next && batchSelectedIds.length === 0) {
                                setBatchSelectedIds(
                                  members.map((m) => m.user_id)
                                )
                              }
                              return next
                            })
                          }}
                        >
                          <Layers className='size-3.5' />
                          {batchOpen ? '收起批量分配' : '批量分配'}
                        </Button>
                      </div>
                      <div className='grid gap-3 sm:grid-cols-2'>
                        <div className='grid gap-1.5'>
                          <Label htmlFor='alloc-user'>选择组织成员</Label>
                          <Select
                            value={effectiveUserId}
                            onValueChange={setSelectedUserId}
                            disabled={members.length === 0}
                          >
                            <SelectTrigger id='alloc-user'>
                              <SelectValue placeholder='请选择组织成员' />
                            </SelectTrigger>
                            <SelectContent>
                              {members.map((m) => (
                                <SelectItem key={m.user_id} value={m.user_id}>
                                  {m.name
                                    ? `${m.name} (${m.email ?? m.user_id})`
                                    : (m.email ?? m.user_id)}
                                  {m.suspended ? ' [已暂停]' : ''}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <div className='grid gap-1.5'>
                          <Label htmlFor='alloc-amt'>
                            配额上限（
                            {currencyUnitLabel(
                              org.settlement_currency,
                              registry
                            )}
                            ）
                          </Label>
                          <Input
                            id='alloc-amt'
                            value={amount}
                            onChange={(event) => setAmount(event.target.value)}
                            placeholder='例如 50.00'
                            required
                          />
                        </div>
                        <div className='grid gap-1.5'>
                          <Label htmlFor='alloc-exp'>到期时间（可选）</Label>
                          <Input
                            id='alloc-exp'
                            type='datetime-local'
                            value={expiresAt}
                            onChange={(event) =>
                              setExpiresAt(event.target.value)
                            }
                          />
                        </div>
                        <div className='grid gap-1.5'>
                          <Label htmlFor='alloc-reason'>分配原因（可选）</Label>
                          <Input
                            id='alloc-reason'
                            value={reason}
                            onChange={(event) => setReason(event.target.value)}
                            placeholder='研发团队月度预算'
                          />
                        </div>
                      </div>
                      <div className='flex justify-end'>
                        <Button
                          type='submit'
                          size='sm'
                          disabled={
                            upsertMutation.isPending || members.length === 0
                          }
                        >
                          <Plus className='size-3.5' />
                          {upsertMutation.isPending ? '分配中…' : '分配配额'}
                        </Button>
                      </div>
                    </form>
                  )}

                  {isTeam && batchOpen && (
                    <div className='space-y-3 rounded-md border bg-muted/30 p-3'>
                      <div className='grid gap-3 sm:grid-cols-2'>
                        <div className='grid gap-1.5'>
                          <Label htmlFor='alloc-batch-amt'>
                            统一配额（
                            {currencyUnitLabel(
                              org.settlement_currency,
                              registry
                            )}
                            ）
                          </Label>
                          <Input
                            id='alloc-batch-amt'
                            value={batchAmount}
                            onChange={(e) => setBatchAmount(e.target.value)}
                            placeholder='例如 20.00'
                          />
                        </div>
                        <div className='grid gap-1.5'>
                          <Label htmlFor='alloc-batch-reason'>
                            统一说明（可选）
                          </Label>
                          <Input
                            id='alloc-batch-reason'
                            value={batchReason}
                            onChange={(e) => setBatchReason(e.target.value)}
                            placeholder='月度统一额度'
                          />
                        </div>
                      </div>
                      <div className='max-h-40 space-y-1.5 overflow-y-auto rounded border bg-background p-2'>
                        {members.map((m) => {
                          const checked = batchSelectedIds.includes(m.user_id)
                          return (
                            <label
                              key={m.user_id}
                              className='flex items-center gap-2 text-xs'
                            >
                              <Checkbox
                                checked={checked}
                                onCheckedChange={(val) =>
                                  setBatchSelectedIds((prev) =>
                                    val === true
                                      ? [...new Set([...prev, m.user_id])]
                                      : prev.filter((id) => id !== m.user_id)
                                  )
                                }
                              />
                              <span className='font-medium'>
                                {m.name || m.email || m.user_id}
                              </span>
                              <span className='font-mono text-muted-foreground'>
                                {m.email}
                              </span>
                            </label>
                          )
                        })}
                      </div>
                      <div className='flex justify-end'>
                        <Button
                          type='button'
                          size='sm'
                          disabled={batchMutation.isPending}
                          onClick={() => {
                            setError(null)
                            batchMutation.mutate()
                          }}
                        >
                          {batchMutation.isPending ? '提交中…' : '提交批量分配'}
                        </Button>
                      </div>
                    </div>
                  )}

                  <div className='flex items-center justify-between'>
                    <h3 className='text-sm font-medium'>已有成员配额</h3>
                    <div className='flex items-center gap-2'>
                      <Label htmlFor='alloc-show-revoked' className='text-xs'>
                        显示已吊销
                      </Label>
                      <Switch
                        id='alloc-show-revoked'
                        checked={includeRevoked}
                        onCheckedChange={setIncludeRevoked}
                      />
                    </div>
                  </div>

                  <QueryContent query={allocationsQuery}>
                    {({ items, budget_summary }) => (
                      <div className='space-y-4'>
                        {budget_summary && (
                          <div className='grid gap-3 sm:grid-cols-3'>
                            <StatCard
                              label='组织可用余额'
                              value={
                                <Amount
                                  atoms={budget_summary.wallet_available_atoms}
                                  currency={budget_summary.currency}
                                  registry={registry}
                                />
                              }
                            />
                            <StatCard
                              label='成员已分配总额'
                              value={
                                <Amount
                                  atoms={budget_summary.total_allocated_atoms}
                                  currency={budget_summary.currency}
                                  registry={registry}
                                />
                              }
                            />
                            <StatCard
                              label='成员剩余配额总和'
                              value={
                                <Amount
                                  atoms={
                                    budget_summary.total_allocation_remaining_atoms
                                  }
                                  currency={budget_summary.currency}
                                  registry={registry}
                                />
                              }
                              hint={
                                budget_summary.overallocated ? (
                                  <Badge
                                    variant='destructive'
                                    className='text-[10px]'
                                  >
                                    超配预警
                                  </Badge>
                                ) : (
                                  '正常'
                                )
                              }
                            />
                          </div>
                        )}

                        {items.length === 0 ? (
                          <div className='rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground'>
                            该组织暂无成员子配额记录。
                          </div>
                        ) : (
                          <div className='overflow-x-auto rounded-md border'>
                            <Table>
                              <TableHeader>
                                <TableRow>
                                  <TableHead>成员</TableHead>
                                  <TableHead className='text-right'>
                                    配额 / 已用 / 剩余
                                  </TableHead>
                                  <TableHead>到期 / 状态</TableHead>
                                  <TableHead className='text-right'>
                                    操作
                                  </TableHead>
                                </TableRow>
                              </TableHeader>
                              <TableBody>
                                {items.map((item) => {
                                  const revoked = Boolean(item.revoked_at)
                                  return (
                                    <TableRow key={item.id}>
                                      <TableCell className='text-xs'>
                                        <div className='font-medium'>
                                          {item.user_name ??
                                            item.user_email ??
                                            '成员'}
                                        </div>
                                        <div className='font-mono text-muted-foreground'>
                                          {item.user_email ?? item.user_id}
                                        </div>
                                        {item.reason && (
                                          <div className='text-muted-foreground'>
                                            {item.reason}
                                          </div>
                                        )}
                                      </TableCell>
                                      <TableCell className='text-right text-xs'>
                                        <div className='font-medium'>
                                          <Amount
                                            atoms={item.allocated_atoms}
                                            currency={item.currency}
                                            registry={registry}
                                          />
                                        </div>
                                        <div className='text-muted-foreground'>
                                          已用{' '}
                                          <Amount
                                            atoms={item.spent_atoms}
                                            currency={item.currency}
                                            registry={registry}
                                          />{' '}
                                          · 余{' '}
                                          <Amount
                                            atoms={item.remaining_atoms}
                                            currency={item.currency}
                                            registry={registry}
                                          />
                                        </div>
                                      </TableCell>
                                      <TableCell className='text-xs'>
                                        {revoked ? (
                                          <Badge variant='destructive'>
                                            已吊销
                                          </Badge>
                                        ) : (
                                          <Badge variant='secondary'>
                                            生效中
                                          </Badge>
                                        )}
                                        {item.expires_at && (
                                          <div className='mt-0.5 text-muted-foreground'>
                                            至 {formatDateTime(item.expires_at)}
                                          </div>
                                        )}
                                      </TableCell>
                                      <TableCell className='text-right'>
                                        {!revoked && (
                                          <div className='inline-flex items-center gap-1'>
                                            <Button
                                              type='button'
                                              size='icon'
                                              variant='ghost'
                                              aria-label='编辑配额'
                                              onClick={() => setEditing(item)}
                                            >
                                              <Pencil className='size-3.5' />
                                            </Button>
                                            <Button
                                              type='button'
                                              size='icon'
                                              variant='ghost'
                                              aria-label='吊销配额'
                                              onClick={() => setRevoking(item)}
                                            >
                                              <Ban className='size-3.5 text-destructive' />
                                            </Button>
                                          </div>
                                        )}
                                      </TableCell>
                                    </TableRow>
                                  )
                                })}
                              </TableBody>
                            </Table>
                          </div>
                        )}
                      </div>
                    )}
                  </QueryContent>
                </TabsContent>

                <TabsContent value='members'>
                  <QueryContent query={membersQuery}>
                    {({ items }) => (
                      <OrgMembersPanel org={org} members={items} />
                    )}
                  </QueryContent>
                </TabsContent>

                <TabsContent value='overview'>
                  <OrgOverviewPanel org={org} />
                </TabsContent>

                <TabsContent value='risk'>
                  <OrgRiskControlPanel key={org.id} org={org} />
                </TabsContent>

                <TabsContent value='usage'>
                  <OrgUsageAndInvoicesPanel org={org} />
                </TabsContent>
              </Tabs>
            </div>
          )}
        </SheetContent>
      </Sheet>

      {org && editing && (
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
