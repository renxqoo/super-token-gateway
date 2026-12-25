import { useMemo, useState } from 'react'
import { z } from 'zod'
import { enterpriseApi } from '@/api'
import { ErrorAlert } from '@gateway/console-ui/display/error-alert'
import { FormDialog, SelectField, TextField } from '@gateway/console-ui/form'
import { useApiMutation } from '@gateway/console-ui/hooks/use-api-mutation'
import {
  isoToLocalInput,
  localInputToIso,
} from '@gateway/console-ui/lib/datetime'
import {
  atomsToDecimal,
  currencyUnitLabel,
  decimalToAtoms,
  isValidCurrencyAmount,
  resolveCurrencyMetadata,
  type CurrencyCatalog,
} from '@gateway/console-ui/lib/money'
import {
  currencyAmount,
  optionalDateTime,
  optionalText,
  uuidSchema,
} from '@gateway/console-ui/lib/validation'
import { Button } from '@gateway/console-ui/ui/button'
import { Checkbox } from '@gateway/console-ui/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@gateway/console-ui/ui/dialog'
import { Input } from '@gateway/console-ui/ui/input'
import { Label } from '@gateway/console-ui/ui/label'
import { type SettlementCurrency } from '@gateway/kernel'
import { Loader2 } from 'lucide-react'
import { type MemberAllocation } from '@/api/enterprise'
import { type OrgMember } from '@/api/orgs'

export function AllocationDialog({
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
      refresh={['client-org-allocations', 'client-self-allocation-check']}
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

export function BatchAllocationDialog({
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
    refresh: ['client-org-allocations', 'client-self-allocation-check'],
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
                step={1}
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
