import { useState } from 'react'
import { z } from 'zod'
import { useQuery } from '@tanstack/react-query'
import { upstreamApi } from '@/api'
import { type UpstreamAccount, type UpstreamBalance } from '@/api/upstream'
import {
  amount,
  currencySchema,
  optionalText,
  reasonSchema,
  referenceSchema,
  requiredText,
} from '@/lib/validation'
import { Badge } from '@/components/ui/badge'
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
import {
  defaultUpstreamCurrency,
  sortUpstreamBalances,
} from './upstream-balance-utils'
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

const balanceRefresh = [
  'upstream-balances',
  'upstream-balance',
  'upstream-accounts',
  'transactions',
]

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
        currency: defaultUpstreamCurrency(account.balances),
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
          <TextField
            control={control}
            name='currency'
            label='币种'
            placeholder='例如 CNY / USD'
          />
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
        currency: defaultUpstreamCurrency(account.balances),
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
          <TextField
            control={control}
            name='currency'
            label='币种'
            placeholder='例如 CNY / USD'
          />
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

function CurrencyBalanceCard({ balance }: { balance: UpstreamBalance }) {
  const { currency, balance_atoms, reserved_atoms, spent_atoms } = balance
  return (
    <div className='space-y-2 rounded-md border p-3'>
      <Badge variant='outline' className='font-mono'>
        {currency}
      </Badge>
      <DetailList
        items={[
          {
            label: '余额',
            value: <Amount atoms={balance_atoms} currency={currency} />,
          },
          {
            label: '预占',
            value: <Amount atoms={reserved_atoms} currency={currency} />,
          },
          {
            label: '已用',
            value: <Amount atoms={spent_atoms} currency={currency} />,
          },
        ]}
      />
    </div>
  )
}

function AllBalances({ id }: { id: string }) {
  const query = useQuery({
    queryKey: ['upstream-balances', id],
    queryFn: () => upstreamApi.listBalances(id),
  })
  return (
    <QueryContent query={query}>
      {({ items }) => {
        const sorted = sortUpstreamBalances(items)
        if (sorted.length === 0) {
          return (
            <p className='rounded-md border border-dashed p-3 text-sm text-muted-foreground'>
              该上游账户暂无已入账币种，可先登记充值或在下方按币种查询。
            </p>
          )
        }
        return (
          <div className='space-y-3'>
            {sorted.map((item) => (
              <CurrencyBalanceCard key={item.currency} balance={item} />
            ))}
          </div>
        )
      }}
    </QueryContent>
  )
}

function BalanceLookup({ id, currency }: { id: string; currency: string }) {
  const query = useQuery({
    queryKey: ['upstream-balance', id, currency],
    queryFn: () => upstreamApi.getBalance(id, currency),
  })
  return (
    <QueryContent query={query}>
      {(balance) => <CurrencyBalanceCard balance={balance} />}
    </QueryContent>
  )
}

export function UpstreamBalanceSheet({ account, onClose }: AccountDialogProps) {
  const [lookupCurrency, setLookupCurrency] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const trimmed = draft.trim()
  const valid = currencySchema.safeParse(trimmed).success
  return (
    <DetailSheet
      open
      onClose={onClose}
      title='上游账户余额'
      description={account.name}
    >
      <div className='space-y-2'>
        <h3 className='text-sm font-medium'>全部已入账币种</h3>
        <AllBalances id={account.id} />
      </div>
      <div className='space-y-3 border-t pt-4'>
        <form
          className='flex items-end gap-2'
          onSubmit={(event) => {
            event.preventDefault()
            if (valid) setLookupCurrency(trimmed)
          }}
        >
          <div className='grid flex-1 gap-2'>
            <Label htmlFor='balance-currency'>查询其他币种</Label>
            <Input
              id='balance-currency'
              placeholder='例如 EUR / JPY'
              value={draft}
              aria-invalid={trimmed.length > 0 && !valid}
              onChange={(event) => setDraft(event.target.value.toUpperCase())}
            />
          </div>
          <Button type='submit' disabled={!valid}>
            查询
          </Button>
        </form>
        {lookupCurrency && (
          <BalanceLookup id={account.id} currency={lookupCurrency} />
        )}
      </div>
    </DetailSheet>
  )
}
