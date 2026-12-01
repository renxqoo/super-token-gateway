import { useState } from 'react'
import { z } from 'zod'
import { useQuery } from '@tanstack/react-query'
import { upstreamApi } from '@/api'
import { type UpstreamAccount } from '@/api/upstream'
import {
  amount,
  currencySchema,
  optionalText,
  reasonSchema,
  referenceSchema,
  requiredText,
} from '@/lib/validation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Amount } from '@/components/display/amount'
import { DetailList } from '@/components/display/detail-list'
import { DetailSheet } from '@/components/display/detail-sheet'
import {
  FormDialog,
  SelectField,
  SwitchField,
  TextField,
  TextareaField,
} from '@/components/form'
import { QueryContent } from '@/components/page/query-content'
import { createReference } from '@/features/shared/external-reference'
import { upstreamStateOptions } from './upstream-options'

type AccountDialogProps = { account: UpstreamAccount; onClose: () => void }

const stateSchema = z.enum(['ACTIVE', 'DISABLED', 'RECONCILE_REQUIRED'])

const accountSchema = z.object({
  name: requiredText('账户名称', 120),
  state: stateSchema,
})

const rechargeSchema = z.object({
  currency: currencySchema,
  amount_decimal: amount('充值金额'),
  external_ref: referenceSchema,
  reason: optionalText('备注', 500),
})

const adjustmentSchema = z.object({
  currency: currencySchema,
  delta_decimal: amount('调整金额', { allowNegative: true }),
  external_ref: referenceSchema,
  allow_negative: z.boolean(),
  reason: reasonSchema,
})

const balanceRefresh = ['upstream-balance', 'upstream-accounts', 'transactions']

export function UpstreamAccountDialog({
  account,
  onClose,
}: {
  account?: UpstreamAccount
  onClose: () => void
}) {
  const currentState = account?.gateway_state ?? account?.state ?? 'ACTIVE'
  return (
    <FormDialog
      title={account ? '编辑上游账户' : '新建上游账户'}
      description='如果提交前账户状态已在网关侧变化，修改状态会失败，请刷新后重试。'
      schema={accountSchema}
      defaultValues={{ name: account?.name ?? '', state: currentState }}
      successText='上游账户已保存'
      refresh={['upstream-accounts']}
      onSubmit={({ name, state }) =>
        account
          ? upstreamApi.updateAccount(account.id, {
              name,
              ...(state === currentState
                ? {}
                : { state, expected_state: currentState }),
            })
          : upstreamApi.createAccount({ name, state })
      }
      onClose={onClose}
    >
      {({ control }) => (
        <>
          <TextField control={control} name='name' label='账户名称' />
          <SelectField
            control={control}
            name='state'
            label='状态'
            options={upstreamStateOptions}
          />
        </>
      )}
    </FormDialog>
  )
}

export function UpstreamRechargeDialog({
  account,
  onClose,
}: AccountDialogProps) {
  return (
    <FormDialog
      title='登记上游充值'
      description={`账户：${account.name}。这里只登记已完成的充值，不会向供应商付款。`}
      schema={rechargeSchema}
      defaultValues={{
        currency: 'USD',
        amount_decimal: '',
        external_ref: createReference('upstream-recharge'),
        reason: '',
      }}
      submitText='确认登记'
      successText='上游充值已登记'
      refresh={balanceRefresh}
      onSubmit={(values) => upstreamApi.rechargeAccount(account.id, values)}
      onClose={onClose}
    >
      {({ control }) => (
        <>
          <TextField control={control} name='amount_decimal' label='充值金额' />
          <TextField control={control} name='currency' label='币种' />
          <div className='full'>
            <TextField
              control={control}
              name='external_ref'
              label='外部参考号'
              description='用于防止重复登记，建议填写付款单号。'
            />
          </div>
          <div className='full'>
            <TextareaField
              control={control}
              name='reason'
              label='备注（选填）'
            />
          </div>
        </>
      )}
    </FormDialog>
  )
}

export function UpstreamAdjustDialog({ account, onClose }: AccountDialogProps) {
  return (
    <FormDialog
      title='上游账户调账'
      description={`账户：${account.name}。正数增加余额，负数减少余额。`}
      schema={adjustmentSchema}
      defaultValues={{
        currency: 'USD',
        delta_decimal: '',
        external_ref: createReference('upstream-adjust'),
        allow_negative: false,
        reason: '',
      }}
      submitText='确认调账'
      destructive
      successText='上游账户已调账'
      refresh={balanceRefresh}
      onSubmit={(values) => upstreamApi.adjustAccount(account.id, values)}
      onClose={onClose}
    >
      {({ control }) => (
        <>
          <TextField control={control} name='delta_decimal' label='调整金额' />
          <TextField control={control} name='currency' label='币种' />
          <div className='full'>
            <TextField
              control={control}
              name='external_ref'
              label='外部参考号'
              description='用于防止重复调账。'
            />
          </div>
          <div className='full'>
            <SwitchField
              control={control}
              name='allow_negative'
              label='允许余额为负'
            />
          </div>
          <div className='full'>
            <TextareaField control={control} name='reason' label='原因' />
          </div>
        </>
      )}
    </FormDialog>
  )
}

function Balance({ id, currency }: { id: string; currency: string }) {
  const query = useQuery({
    queryKey: ['upstream-balance', id, currency],
    queryFn: () => upstreamApi.getBalance(id, currency),
  })
  return (
    <QueryContent query={query}>
      {(balance) => (
        <DetailList
          items={[
            {
              label: '余额',
              value: (
                <Amount atoms={balance.balance_atoms} currency={currency} />
              ),
            },
            {
              label: '预占',
              value: (
                <Amount atoms={balance.reserved_atoms} currency={currency} />
              ),
            },
            {
              label: '已用',
              value: <Amount atoms={balance.spent_atoms} currency={currency} />,
            },
          ]}
        />
      )}
    </QueryContent>
  )
}

export function UpstreamBalanceSheet({ account, onClose }: AccountDialogProps) {
  const [currency, setCurrency] = useState('USD')
  const [draft, setDraft] = useState('USD')
  const valid = currencySchema.safeParse(draft).success
  return (
    <DetailSheet
      open
      onClose={onClose}
      title='上游账户余额'
      description={account.name}
    >
      <form
        className='flex items-end gap-2'
        onSubmit={(event) => {
          event.preventDefault()
          if (valid) setCurrency(draft.trim())
        }}
      >
        <div className='grid flex-1 gap-2'>
          <Label htmlFor='balance-currency'>币种</Label>
          <Input
            id='balance-currency'
            value={draft}
            aria-invalid={!valid}
            onChange={(event) => setDraft(event.target.value.toUpperCase())}
          />
        </div>
        <Button type='submit' disabled={!valid}>
          查询
        </Button>
      </form>
      <Balance id={account.id} currency={currency} />
    </DetailSheet>
  )
}
