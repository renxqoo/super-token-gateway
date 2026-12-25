import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { orgsApi } from '@/api'
import {
  isoToLocalInput,
  localInputToIso,
} from '@gateway/console-ui/lib/datetime'
import {
  atomsToDecimal,
  currencyUnitLabel,
  decimalToAtoms,
  isValidCurrencyAmount,
} from '@gateway/console-ui/lib/money'
import { Alert, AlertDescription } from '@gateway/console-ui/ui/alert'
import { Button } from '@gateway/console-ui/ui/button'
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
import { toast } from 'sonner'
import { type AdminMemberAllocation, type AdminOrg } from '@/api/orgs'
import { describeError } from '@/lib/api-error'
import { useCurrencies } from '@/hooks/use-currencies'

export function EditAllocationDialog({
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
      return orgsApi.updateOrgAllocation(org.id, allocation.id, {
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
      <DialogContent className='sm:max-w-[480px]'>
        <DialogHeader>
          <DialogTitle>编辑成员配额</DialogTitle>
          <DialogDescription className='font-mono-tabular'>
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
              className='font-mono-tabular font-semibold'
              required
            />
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='edit-alloc-exp'>到期时间（可选）</Label>
            <Input
              id='edit-alloc-exp'
              type='datetime-local'
              step={1}
              value={expiresAt}
              onChange={(event) => setExpiresAt(event.target.value)}
              className='font-mono-tabular'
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
