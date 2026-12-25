import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { orgsApi } from '@/api'
import { localInputToIso } from '@gateway/console-ui/lib/datetime'
import {
  currencyUnitLabel,
  decimalToAtoms,
  isValidCurrencyAmount,
} from '@gateway/console-ui/lib/money'
import { uuidSchema } from '@gateway/console-ui/lib/validation'
import { Alert, AlertDescription } from '@gateway/console-ui/ui/alert'
import { Button } from '@gateway/console-ui/ui/button'
import { Checkbox } from '@gateway/console-ui/ui/checkbox'
import { Input } from '@gateway/console-ui/ui/input'
import { Label } from '@gateway/console-ui/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { Plus, X } from 'lucide-react'
import { toast } from 'sonner'
import {
  type AdminOrg,
  type AdminOrgMember,
  type UpsertMemberAllocationInput,
} from '@/api/orgs'
import { describeError } from '@/lib/api-error'
import { useCurrencies } from '@/hooks/use-currencies'

export { EditAllocationDialog } from './edit-allocation-dialog'

export function OrgAllocationForms({
  org,
  members,
  mode,
  onClose,
  onMutated,
}: {
  org: AdminOrg
  members: AdminOrgMember[]
  mode: 'single' | 'batch'
  onClose: () => void
  onMutated: () => void
}) {
  const { registry } = useCurrencies()
  const [selectedUserId, setSelectedUserId] = useState('')
  const [amount, setAmount] = useState('')
  const [expiresAt, setExpiresAt] = useState('')
  const [reason, setReason] = useState('')
  const [batchSelectedIds, setBatchSelectedIds] = useState<string[]>(() =>
    members.map((m) => m.user_id)
  )
  const [batchAmount, setBatchAmount] = useState('')
  const [batchReason, setBatchReason] = useState('')
  const [error, setError] = useState<string | null>(null)

  const effectiveUserId = selectedUserId || members[0]?.user_id || ''
  const effectiveBatchIds =
    batchSelectedIds.length > 0
      ? batchSelectedIds
      : members.map((m) => m.user_id)

  const upsertMutation = useMutation({
    mutationFn: () => {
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
      return orgsApi.upsertOrgAllocation(org.id, {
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
      onMutated()
    },
    onError: (err) => setError(describeError(err).message),
  })

  const batchMutation = useMutation({
    mutationFn: () => {
      if (effectiveBatchIds.length === 0) {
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
      const items: UpsertMemberAllocationInput[] = effectiveBatchIds.map(
        (uid) => ({
          user_id: uid,
          allocated_atoms: atoms,
          ...(batchReason.trim() ? { reason: batchReason.trim() } : {}),
        })
      )
      return orgsApi.batchUpsertOrgAllocations(org.id, { items })
    },
    onSuccess: ({ data }) => {
      toast.success(`已批量分配 ${data.items.length} 条成员配额`)
      setBatchAmount('')
      setBatchReason('')
      setBatchSelectedIds([])
      setError(null)
      onMutated()
    },
    onError: (err) => setError(describeError(err).message),
  })

  return (
    <div className='space-y-3'>
      {error && (
        <Alert variant='destructive'>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {mode === 'single' ? (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            setError(null)
            upsertMutation.mutate()
          }}
          className='token-well space-y-3.5 p-4'
        >
          <div className='flex items-center justify-between gap-2'>
            <h3 className='text-[13.5px] font-semibold text-[var(--text-primary)]'>
              新增 / 覆盖成员配额
            </h3>
            <Button
              type='button'
              size='icon'
              variant='ghost'
              aria-label='收起分配表单'
              onClick={onClose}
              className='size-7 text-[var(--text-muted)]'
            >
              <X className='size-3.5' aria-hidden='true' />
            </Button>
          </div>

          <div className='grid gap-3.5 sm:grid-cols-2'>
            <div className='grid gap-1.5'>
              <Label htmlFor='alloc-user'>选择组织成员</Label>
              <Select
                value={effectiveUserId}
                onValueChange={setSelectedUserId}
                disabled={members.length === 0}
              >
                <SelectTrigger id='alloc-user' className='w-full'>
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
                配额上限（{currencyUnitLabel(org.settlement_currency, registry)}
                ）
              </Label>
              <Input
                id='alloc-amt'
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
                placeholder='例如 50.00'
                className='font-mono-tabular font-semibold'
                required
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='alloc-exp'>到期时间（可选）</Label>
              <Input
                id='alloc-exp'
                type='datetime-local'
                step={1}
                value={expiresAt}
                onChange={(event) => setExpiresAt(event.target.value)}
                className='font-mono-tabular'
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

          <div className='flex justify-end gap-2'>
            <Button type='button' size='sm' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button
              type='submit'
              size='sm'
              disabled={upsertMutation.isPending || members.length === 0}
            >
              <Plus className='size-3.5' aria-hidden='true' />
              <span>{upsertMutation.isPending ? '分配中…' : '分配配额'}</span>
            </Button>
          </div>
        </form>
      ) : (
        <div className='token-well space-y-3.5 p-4'>
          <div className='flex items-center justify-between gap-2'>
            <h3 className='text-[13.5px] font-semibold text-[var(--text-primary)]'>
              批量分配成员配额
            </h3>
            <Button
              type='button'
              size='icon'
              variant='ghost'
              aria-label='收起批量分配'
              onClick={onClose}
              className='size-7 text-[var(--text-muted)]'
            >
              <X className='size-3.5' aria-hidden='true' />
            </Button>
          </div>
          <div className='grid gap-3.5 sm:grid-cols-2'>
            <div className='grid gap-1.5'>
              <Label htmlFor='alloc-batch-amt'>
                统一配额（{currencyUnitLabel(org.settlement_currency, registry)}
                ）
              </Label>
              <Input
                id='alloc-batch-amt'
                value={batchAmount}
                onChange={(event) => setBatchAmount(event.target.value)}
                placeholder='例如 20.00'
                className='font-mono-tabular font-semibold'
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='alloc-batch-reason'>统一说明（可选）</Label>
              <Input
                id='alloc-batch-reason'
                value={batchReason}
                onChange={(event) => setBatchReason(event.target.value)}
                placeholder='月度统一额度'
              />
            </div>
          </div>
          <div className='max-h-40 space-y-1.5 overflow-y-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5'>
            {members.map((m) => {
              const checked = effectiveBatchIds.includes(m.user_id)
              return (
                <label
                  key={m.user_id}
                  className='flex cursor-pointer items-center gap-2 text-[12px]'
                >
                  <Checkbox
                    checked={checked}
                    onCheckedChange={(val) =>
                      setBatchSelectedIds(() =>
                        val === true
                          ? [...new Set([...effectiveBatchIds, m.user_id])]
                          : effectiveBatchIds.filter((id) => id !== m.user_id)
                      )
                    }
                  />
                  <span className='font-medium text-[var(--text-primary)]'>
                    {m.name || m.email || m.user_id}
                  </span>
                  <span className='font-mono-tabular text-[var(--text-muted)]'>
                    {m.email}
                  </span>
                </label>
              )
            })}
          </div>
          <div className='flex justify-end gap-2'>
            <Button type='button' size='sm' variant='outline' onClick={onClose}>
              取消
            </Button>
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
    </div>
  )
}
