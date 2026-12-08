import { useState } from 'react'
import { z } from 'zod'
import { useQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { financeApi } from '@/api'
import {
  type ReconciliationBudget,
  type ReconciliationPolicy,
} from '@/api/finance'
import { atomsToDecimal } from '@/lib/money'
import {
  amount,
  currencySchema,
  integer,
  optionalUuid,
  uuidSchema,
} from '@/lib/validation'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Amount } from '@/components/display/amount'
import { DetailList } from '@/components/display/detail-list'
import { StatusBadge } from '@/components/display/status-badge'
import {
  ApiForm,
  ComboboxField,
  NumberField,
  SwitchField,
  TextField,
} from '@/components/form'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { DataGrid } from '@/components/resource-table'
import { CurrencyField } from '@/features/shared/currency-select'
import {
  useBillingAccounts,
  useChannels,
} from '@/features/shared/entity-options'

type SavedLimit = { currency: string; limit_atoms: string; used_atoms: string }

const budgetSchema = z.object({
  currency: currencySchema,
  limit_decimal: amount('预算上限', { allowZero: true }),
})

const policySchema = z.object({
  billing_account_id: optionalUuid,
  channel_id: uuidSchema,
  supplier_currency: currencySchema,
  age_seconds: integer('最短账龄', 1, 2_147_483_647),
  max_customer_decimal: amount('单笔客户金额上限'),
  limit_decimal: amount('累计上限'),
  include_historical: z.boolean(),
  enabled: z.boolean(),
})

function SavedResult({ value }: { value: SavedLimit }) {
  return (
    <DetailList
      items={[
        {
          label: '已保存的上限',
          value: <Amount atoms={value.limit_atoms} currency={value.currency} />,
        },
        {
          label: '已使用',
          value: <Amount atoms={value.used_atoms} currency={value.currency} />,
        },
      ]}
    />
  )
}

export function BudgetForm() {
  const [saved, setSaved] = useState<SavedLimit | null>(null)
  const [editing, setEditing] = useState<ReconciliationBudget | null>(null)
  const query = useQuery({
    queryKey: ['reconciliation-budgets'],
    queryFn: financeApi.listReconciliationBudgets,
    retry: false,
  })
  const columns: ColumnDef<ReconciliationBudget>[] = [
    { accessorKey: 'currency', header: '币种' },
    {
      accessorKey: 'limit_atoms',
      header: '预算上限',
      cell: ({ row }) => (
        <Amount
          atoms={row.original.limit_atoms}
          currency={row.original.currency}
          compact
        />
      ),
    },
    {
      accessorKey: 'used_atoms',
      header: '已使用',
      cell: ({ row }) => (
        <Amount
          atoms={row.original.used_atoms}
          currency={row.original.currency}
          compact
        />
      ),
    },
    {
      id: 'actions',
      cell: ({ row }) => (
        <Button
          size='sm'
          variant='outline'
          onClick={() => setEditing(row.original)}
        >
          编辑
        </Button>
      ),
    },
  ]
  return (
    <SectionCard
      title='对账预算'
      description='按币种查看当前对账预算与已使用额度，点击编辑或直接新增配置。'
    >
      {query.data && (
        <QueryContent query={query}>
          {({ items }) => (
            <DataGrid
              rows={items}
              columns={columns}
              getRowId={(item) => item.currency}
              emptyText='暂未配置对账预算'
            />
          )}
        </QueryContent>
      )}
      <ApiForm
        key={editing ? `${editing.currency}:${editing.limit_atoms}` : 'new'}
        schema={budgetSchema}
        defaultValues={{
          currency: editing?.currency ?? '',
          limit_decimal: editing ? atomsToDecimal(editing.limit_atoms) : '',
        }}
        submitText='保存预算'
        successText='对账预算已保存'
        refresh={['reconciliation-budgets']}
        onSubmit={async ({ currency, limit_decimal }) => {
          const { data, pending } = await financeApi.saveReconciliationBudget(
            currency,
            { limit_decimal }
          )
          return { pending, data: { ...data, currency } }
        }}
        onDone={({ data }) => {
          setSaved(data)
          setEditing(null)
        }}
      >
        {({ control }) => (
          <>
            <CurrencyField control={control} name='currency' label='币种' />
            <TextField
              control={control}
              name='limit_decimal'
              label='预算上限'
              description='可以为 0。'
            />
          </>
        )}
      </ApiForm>
      {saved && <SavedResult value={saved} />}
    </SectionCard>
  )
}

export function PolicyForm() {
  const accounts = useBillingAccounts()
  const channels = useChannels()
  const [saved, setSaved] = useState<SavedLimit | null>(null)
  const [editing, setEditing] = useState<ReconciliationPolicy | null>(null)
  const query = useQuery({
    queryKey: ['reconciliation-policies'],
    queryFn: financeApi.listReconciliationPolicies,
    retry: false,
  })
  const columns: ColumnDef<ReconciliationPolicy>[] = [
    {
      id: 'scope',
      header: '适用范围',
      cell: ({ row }) => (
        <div className='space-y-0.5 text-xs'>
          <div className='font-medium'>
            {row.original.channel_name ?? row.original.channel_id.slice(0, 8)}
          </div>
          <div className='text-muted-foreground'>
            {row.original.billing_account_id
              ? (row.original.billing_account_name ??
                row.original.billing_account_id.slice(0, 8))
              : '全部账户'}{' '}
            · {row.original.supplier_currency}
          </div>
        </div>
      ),
    },
    {
      accessorKey: 'enabled',
      header: '状态',
      cell: ({ row }) => (
        <div className='flex flex-wrap gap-1'>
          <StatusBadge domain='enabled' value={row.original.enabled} />
          {row.original.include_historical && (
            <Badge variant='outline' className='text-[11px]'>
              含历史
            </Badge>
          )}
        </div>
      ),
    },
    {
      id: 'usage',
      header: '已用 / 上限',
      cell: ({ row }) => (
        <span className='text-xs tabular-nums'>
          <Amount
            atoms={row.original.used_atoms}
            currency={row.original.supplier_currency}
            compact
          />{' '}
          /{' '}
          <Amount
            atoms={row.original.limit_atoms}
            currency={row.original.supplier_currency}
            compact
          />
        </span>
      ),
    },
    {
      id: 'actions',
      cell: ({ row }) => (
        <Button
          size='sm'
          variant='outline'
          onClick={() => setEditing(row.original)}
        >
          编辑
        </Button>
      ),
    },
  ]
  return (
    <SectionCard
      title='对账策略'
      description='按计费账户、渠道和上游币种查看并维护自动对账策略。'
    >
      {query.data && (
        <QueryContent query={query}>
          {({ items }) => (
            <DataGrid
              rows={items}
              columns={columns}
              getRowId={(item) => item.id}
              emptyText='暂未配置对账策略'
            />
          )}
        </QueryContent>
      )}
      <ApiForm
        key={
          editing
            ? `${editing.id}:${editing.limit_atoms}:${editing.enabled}`
            : 'new'
        }
        schema={policySchema}
        defaultValues={{
          billing_account_id: editing?.billing_account_id ?? '',
          channel_id: editing?.channel_id ?? '',
          supplier_currency: editing?.supplier_currency ?? '',
          age_seconds: editing?.age_seconds ?? 86_400,
          max_customer_decimal: editing
            ? atomsToDecimal(editing.max_customer_atoms)
            : '',
          limit_decimal: editing ? atomsToDecimal(editing.limit_atoms) : '',
          include_historical: editing?.include_historical ?? false,
          enabled: editing?.enabled ?? false,
        }}
        submitText='保存策略'
        successText='对账策略已保存'
        refresh={['reconciliation-cases', 'reconciliation-policies']}
        onSubmit={async ({ billing_account_id, ...values }) => {
          const { data, pending } = await financeApi.saveReconciliationPolicy({
            ...values,
            billing_account_id: billing_account_id ?? null,
          })
          return {
            pending,
            data: { ...data, currency: values.supplier_currency },
          }
        }}
        onDone={({ data }) => {
          setSaved(data)
          setEditing(null)
        }}
      >
        {({ control }) => (
          <>
            <ComboboxField
              control={control}
              name='billing_account_id'
              label='计费账户'
              options={accounts.options}
              loading={accounts.loading}
              emptyLabel='全部账户'
            />
            <ComboboxField
              control={control}
              name='channel_id'
              label='渠道'
              options={channels.options}
              loading={channels.loading}
            />
            <CurrencyField
              control={control}
              name='supplier_currency'
              label='上游币种'
            />
            <NumberField
              control={control}
              name='age_seconds'
              label='最短账龄（秒）'
            />
            <TextField
              control={control}
              name='max_customer_decimal'
              label='单笔客户金额上限'
            />
            <TextField
              control={control}
              name='limit_decimal'
              label='累计上限'
            />
            <SwitchField
              control={control}
              name='include_historical'
              label='包含历史请求'
            />
            <SwitchField control={control} name='enabled' label='启用策略' />
          </>
        )}
      </ApiForm>
      {saved && <SavedResult value={saved} />}
    </SectionCard>
  )
}
