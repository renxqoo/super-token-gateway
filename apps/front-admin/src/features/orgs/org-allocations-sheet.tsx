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
import { formatDateTime, isoToLocalInput, localInputToIso } from '@/lib/datetime'
import {
  atomsToDecimal,
  currencyUnitLabel,
  decimalToAtoms,
  isValidCurrencyAmount,
} from '@/lib/money'
import { uuidSchema } from '@/lib/validation'
import { useCurrencies } from '@/hooks/use-currencies'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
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
import { Textarea } from '@/components/ui/textarea'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { Amount } from '@/components/display/amount'
import { QueryContent } from '@/components/page/query-content'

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
  const [userId, setUserId] = useState('')
  const [amount, setAmount] = useState('')
  const [expiresAt, setExpiresAt] = useState('')
  const [reason, setReason] = useState('')
  const [batchOpen, setBatchOpen] = useState(false)
  const [batchText, setBatchText] = useState('')
  const [editing, setEditing] = useState<AdminMemberAllocation | null>(null)
  const [revoking, setRevoking] = useState<AdminMemberAllocation | null>(null)
  const [error, setError] = useState<string | null>(null)

  const allocationsQuery = useQuery({
    queryKey: ['admin-org-allocations', org?.id, includeRevoked],
    queryFn: () =>
      opsApi.listOrgAllocations(org!.id, {
        include_revoked: includeRevoked ? 'true' : 'false',
      }),
    enabled: Boolean(org),
  })

  const upsertMutation = useMutation({
    mutationFn: () => {
      if (!org) throw new Error('未选择组织')
      if (!uuidSchema.safeParse(userId.trim()).success) {
        throw new Error('请填写有效的成员用户 UUID')
      }
      if (
        !isValidCurrencyAmount(amount, org.settlement_currency, { registry })
      ) {
        throw new Error(`配额金额无效（正数 ${org.settlement_currency}）`)
      }
      const expiresIso = expiresAt ? localInputToIso(expiresAt) : null
      if (expiresAt && !expiresIso) throw new Error('过期时间格式无效')
      return opsApi.upsertOrgAllocation(org.id, {
        user_id: userId.trim(),
        allocated_atoms: decimalToAtoms(amount, org.settlement_currency, {
          registry,
        }),
        expires_at: expiresIso ?? null,
        reason: reason.trim() ? reason.trim() : null,
      })
    },
    onSuccess: () => {
      toast.success('成员子配额已分配')
      setUserId('')
      setAmount('')
      setExpiresAt('')
      setReason('')
      setError(null)
      if (org) {
        void queryClient.invalidateQueries({
          queryKey: ['admin-org-allocations', org.id],
        })
      }
    },
    onError: (err) => setError(describeError(err).message),
  })

  const batchMutation = useMutation({
    mutationFn: () => {
      if (!org) throw new Error('未选择组织')
      const lines = batchText
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
      if (lines.length === 0) throw new Error('请至少输入一行批量配额数据')
      const items: UpsertMemberAllocationInput[] = lines.map((line, idx) => {
        const [rawUserId = '', rawAmount = '', ...reasonParts] = line
          .split(',')
          .map((part) => part.trim())
        if (!uuidSchema.safeParse(rawUserId).success) {
          throw new Error(`第 ${idx + 1} 行用户 UUID 格式无效`)
        }
        if (
          !isValidCurrencyAmount(rawAmount, org.settlement_currency, {
            registry,
          })
        ) {
          throw new Error(
            `第 ${idx + 1} 行金额格式无效（${org.settlement_currency}）`
          )
        }
        const parsedReason = reasonParts.join(',').trim()
        return {
          user_id: rawUserId,
          allocated_atoms: decimalToAtoms(rawAmount, org.settlement_currency, {
            registry,
          }),
          ...(parsedReason ? { reason: parsedReason } : {}),
        }
      })
      return opsApi.batchUpsertOrgAllocations(org.id, { items })
    },
    onSuccess: ({ data }) => {
      toast.success(`已批量分配 ${data.items.length} 条成员配额`)
      setBatchText('')
      setBatchOpen(false)
      setError(null)
      if (org) {
        void queryClient.invalidateQueries({
          queryKey: ['admin-org-allocations', org.id],
        })
      }
    },
    onError: (err) => setError(describeError(err).message),
  })

  const revokeMutation = useMutation({
    mutationFn: (allocationId: string) =>
      opsApi.revokeOrgAllocation(org!.id, allocationId),
    onSuccess: () => {
      toast.success('成员子配额已吊销')
      setRevoking(null)
      if (org) {
        void queryClient.invalidateQueries({
          queryKey: ['admin-org-allocations', org.id],
        })
      }
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  return (
    <>
      <Sheet open={Boolean(org)} onOpenChange={(next) => !next && onClose()}>
        <SheetContent className='w-full overflow-y-auto sm:max-w-3xl'>
          <SheetHeader>
            <SheetTitle>成员子配额管理：{org?.name ?? ''}</SheetTitle>
            <SheetDescription>
              结算币种：{org?.settlement_currency ?? 'USD'} ·
              管理企业组织成员预算子配额、批量分配与紧急吊销。
            </SheetDescription>
          </SheetHeader>
          {org && (
            <div className='space-y-5 px-4 pb-6'>
              {error && (
                <Alert variant='destructive'>
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              )}

              <form
                onSubmit={(event) => {
                  event.preventDefault()
                  setError(null)
                  upsertMutation.mutate()
                }}
                className='space-y-3 rounded-md border p-3'
              >
                <div className='flex items-center justify-between'>
                  <h3 className='text-sm font-medium'>新增 / 覆盖成员配额</h3>
                  <Button
                    type='button'
                    size='sm'
                    variant='outline'
                    onClick={() => setBatchOpen((prev) => !prev)}
                  >
                    <Layers className='size-3.5' />
                    {batchOpen ? '收起批量录入' : '批量分配'}
                  </Button>
                </div>
                <div className='grid gap-3 sm:grid-cols-2'>
                  <div className='grid gap-1.5'>
                    <Label htmlFor='alloc-user'>成员用户 UUID</Label>
                    <Input
                      id='alloc-user'
                      value={userId}
                      onChange={(event) => setUserId(event.target.value)}
                      placeholder='00000000-0000-4000-8000-…'
                      className='font-mono text-xs'
                      required
                    />
                  </div>
                  <div className='grid gap-1.5'>
                    <Label htmlFor='alloc-amt'>
                      配额上限（
                      {currencyUnitLabel(org.settlement_currency, registry)}）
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
                      onChange={(event) => setExpiresAt(event.target.value)}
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
                    disabled={upsertMutation.isPending}
                  >
                    <Plus className='size-3.5' />
                    {upsertMutation.isPending ? '分配中…' : '分配配额'}
                  </Button>
                </div>
              </form>

              {batchOpen && (
                <div className='space-y-2 rounded-md border bg-muted/30 p-3'>
                  <Label htmlFor='alloc-batch'>
                    批量录入（每行格式：user_id,金额,原因）
                  </Label>
                  <Textarea
                    id='alloc-batch'
                    rows={4}
                    value={batchText}
                    onChange={(event) => setBatchText(event.target.value)}
                    placeholder='11111111-1111-4111-8111-111111111111, 20, 月度额度'
                    className='font-mono text-xs'
                  />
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
                {({ items }) =>
                  items.length === 0 ? (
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
                            <TableHead className='text-right'>操作</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {items.map((item) => {
                            const revoked = Boolean(item.revoked_at)
                            return (
                              <TableRow key={item.id}>
                                <TableCell className='text-xs'>
                                  <div className='font-medium'>
                                    {item.user_name ?? item.user_email ?? '成员'}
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
                                    <Badge variant='destructive'>已吊销</Badge>
                                  ) : (
                                    <Badge variant='secondary'>生效中</Badge>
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
                  )
                }
              </QueryContent>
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
