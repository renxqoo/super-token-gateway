import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { financeApi } from '@/api'
import type { TransferOrder } from '@gateway/contracts/wallet-transfers'
import { describeError } from '@/lib/api-error'
import {
  atomsToDecimal,
  billingUnitLabel,
  formatAtoms,
  lotKindLabel,
} from '@/lib/money'
import { useApiMutation } from '@/hooks/use-api-mutation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailSheet } from '@/components/display/detail-sheet'
import { ErrorAlert } from '@/components/display/error-alert'
import { useIntentId } from '@/features/shared/use-intent-id'
import { transferPreview } from './preview'
import { TransferParty, type Party } from './transfer-party'

function useTransferBalance(accountId?: string) {
  return useQuery({
    queryKey: ['transfer-balance', accountId],
    queryFn: () => financeApi.transferBalance(accountId!),
    enabled: !!accountId,
    staleTime: 0,
  })
}

export function TransferForm({ onClose }: { onClose: () => void }) {
  const [source, setSource] = useState<Party>({})
  const [target, setTarget] = useState<Party>({})
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')
  const [order, setOrder] = useState<TransferOrder | null>(null)
  const ids = useIntentId()
  const from = useTransferBalance(source.account?.id)
  const to = useTransferBalance(target.account?.id)
  const preview = transferPreview(amount.trim(), from.data, to.data)
  const currency = source.account?.currency
  const mutation = useApiMutation({
    mutationFn: financeApi.transfer,
    successText: '划转成功',
    inlineError: true,
    refresh: [
      'transfers',
      'transfer-balance',
      'billing-accounts',
      'wallet',
      'ledger-entries',
      'summary',
      'customer-statement',
      'audit-logs',
    ],
    onDone: onClose,
  })
  const uncertain =
    mutation.isError && describeError(mutation.error).outcomeUnknown
  const reference = uncertain ? mutation.variables.external_ref : undefined
  const lookup = useQuery({
    queryKey: ['transfers', 'receipt', reference, mutation.submittedAt],
    enabled: !!reference,
    queryFn: async () => {
      const { items } = await financeApi.listTransfers({
        reference,
        limit: 2,
        offset: 0,
      })
      return items.find((item) => item.external_ref === reference) ?? null
    },
    retry: false,
  })
  const canSubmit =
    source.user?.id !== target.user?.id &&
    !!preview.sourceAfter &&
    !!reason.trim() &&
    !from.error &&
    !to.error &&
    !from.isFetching &&
    !to.isFetching
  function review() {
    if (
      !canSubmit ||
      !source.user ||
      !target.user ||
      !source.account ||
      !target.account ||
      !currency
    )
      return
    const intent = {
      source_user_id: source.user.id,
      source_account_id: source.account.id,
      target_user_id: target.user.id,
      target_account_id: target.account.id,
      currency,
      amount_decimal: amount.trim(),
      reason: reason.trim(),
    }
    setOrder({ ...intent, external_ref: ids.idFor(intent) })
  }
  return (
    <DetailSheet
      open
      title='新建划转'
      description='转出和转入账户须属于不同用户，且币种相同。赠金、赠送积分、授信和已占用资金不参与划转。'
      onClose={() => {
        if (!mutation.isPending) onClose()
      }}
    >
      <fieldset
        className='space-y-5'
        disabled={mutation.isPending || uncertain}
      >
        <TransferParty
          value={source}
          onChange={(next) => {
            setSource(next)
            setAmount('')
            setTarget({})
          }}
        />
        {currency && (
          <div className='rounded-lg bg-muted/60 p-3 text-sm'>
            <div className='flex items-center justify-between'>
              <span>币种</span>
              <strong>{billingUnitLabel(currency)}</strong>
            </div>
            {from.data && (
              <div className='mt-2 flex items-center justify-between'>
                <span>可划转余额 · {lotKindLabel('CASH', currency)}</span>
                <Amount
                  atoms={from.data.transferable_atoms}
                  currency={currency}
                  className='font-semibold'
                />
              </div>
            )}
          </div>
        )}
        <TransferParty value={target} source={source} onChange={setTarget} />
        {from.error && (
          <ErrorAlert error={from.error} onRetry={() => void from.refetch()} />
        )}
        {to.error && (
          <ErrorAlert error={to.error} onRetry={() => void to.refetch()} />
        )}
        <div className='space-y-2'>
          <Label htmlFor='amount'>划转金额</Label>
          <div className='flex gap-2'>
            <Input
              id='amount'
              value={amount}
              inputMode='decimal'
              placeholder='请输入金额'
              onChange={(e) => setAmount(e.target.value)}
            />
            <Button
              variant='outline'
              disabled={!from.data || from.data.transferable_atoms === '0'}
              onClick={() =>
                from.data &&
                setAmount(atomsToDecimal(from.data.transferable_atoms))
              }
            >
              全部划转
            </Button>
          </div>
          {preview.error && (
            <p role='alert' className='text-sm text-destructive'>
              {preview.error}
            </p>
          )}
        </div>
        <div className='space-y-2'>
          <Label htmlFor='reason'>划转原因（必填）</Label>
          <Textarea
            id='reason'
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder='填写原因，便于后续核对'
          />
        </div>
        {preview.sourceAfter && (
          <div className='space-y-2 rounded-lg border p-4 text-sm tabular-nums'>
            <h3 className='font-medium'>
              预计可用余额（{billingUnitLabel(currency!)}）
            </h3>
            <p>
              转出方 {formatAtoms(from.data?.available_atoms)} →{' '}
              {formatAtoms(preview.sourceAfter)}
            </p>
            <p>
              转入方 {formatAtoms(to.data?.available_atoms)} →{' '}
              {formatAtoms(preview.targetAfter)}
            </p>
          </div>
        )}
      </fieldset>
      {mutation.isError && (
        <>
          {lookup.data ? (
            <div role='status'>
              <p>划转已完成</p>
              划转单号 <CopyableText value={lookup.data.id} />
            </div>
          ) : (
            <ErrorAlert error={mutation.error} />
          )}
          {uncertain && lookup.isFetching && <p>正在按原参考号查单…</p>}
          {uncertain && lookup.isError && (
            <ErrorAlert
              error={lookup.error}
              onRetry={() => void lookup.refetch()}
            />
          )}
          {uncertain &&
            lookup.data === null &&
            !lookup.isFetching &&
            !lookup.isError && <p>暂未查到成功单，请使用原参考号重试。</p>}
          <div>
            本次参考号 <CopyableText value={mutation.variables?.external_ref} />
          </div>
        </>
      )}
      <div className='flex justify-end gap-2'>
        <Button
          variant='outline'
          disabled={mutation.isPending}
          onClick={onClose}
        >
          {uncertain ? '关闭' : '取消'}
        </Button>
        {uncertain ? (
          lookup.data === null &&
          !lookup.isFetching &&
          !lookup.isError && (
            <Button onClick={() => setOrder(mutation.variables)}>
              按原参考号重试
            </Button>
          )
        ) : (
          <Button disabled={!canSubmit || mutation.isPending} onClick={review}>
            核对划转
          </Button>
        )}
      </div>
      {order && (
        <ConfirmDialog
          open
          className='max-h-[90dvh] overflow-y-auto'
          title='确认划转？'
          confirmText='确认划转'
          isLoading={mutation.isPending}
          desc={
            <div className='space-y-2 break-all'>
              <p>
                从 {source.user?.email} 的 {source.account?.name}（
                {order.source_account_id}）
              </p>
              <p>
                转入 {target.user?.email} 的 {target.account?.name}（
                {order.target_account_id}）
              </p>
              <p className='text-base font-semibold text-foreground'>
                {order.amount_decimal} {billingUnitLabel(order.currency)}
              </p>
              <p>原因 {order.reason}</p>
              <p>确认后立即入账，无法直接撤销。</p>
            </div>
          }
          onOpenChange={(open) => {
            if (!open && !mutation.isPending) setOrder(null)
          }}
          handleConfirm={() =>
            mutation.mutate(order, { onError: () => setOrder(null) })
          }
        />
      )}
    </DetailSheet>
  )
}
