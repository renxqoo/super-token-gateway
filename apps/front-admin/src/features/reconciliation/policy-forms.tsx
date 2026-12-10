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
  SelectField,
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
type AgeUnit = 'days' | 'hours' | 'seconds'

const ageUnitMultipliers: Record<AgeUnit, number> = {
  days: 86_400,
  hours: 3_600,
  seconds: 1,
}

const ageUnitOptions = [
  { value: 'days', label: '天' },
  { value: 'hours', label: '小时' },
  { value: 'seconds', label: '秒' },
]

function decomposeAgeSeconds(seconds: number): {
  age_value: number
  age_unit: AgeUnit
} {
  if (seconds >= 86_400 && seconds % 86_400 === 0) {
    return { age_value: seconds / 86_400, age_unit: 'days' }
  }
  if (seconds >= 3_600 && seconds % 3_600 === 0) {
    return { age_value: seconds / 3_600, age_unit: 'hours' }
  }
  return { age_value: seconds, age_unit: 'seconds' }
}

function formatAgeSeconds(seconds: number): string {
  const { age_value, age_unit } = decomposeAgeSeconds(seconds)
  const suffix =
    age_unit === 'days' ? '天' : age_unit === 'hours' ? '小时' : '秒'
  return `${age_value} ${suffix}`
}

const budgetSchema = z.object({
  currency: currencySchema,
  limit_decimal: amount('核销额度上限', { allowZero: true }),
})

const policySchema = z
  .object({
    billing_account_id: optionalUuid,
    channel_id: uuidSchema,
    supplier_currency: currencySchema,
    age_value: integer('最短挂起时长', 1, 2_147_483_647),
    age_unit: z.enum(['days', 'hours', 'seconds']),
    max_customer_decimal: amount('单笔客户金额上限'),
    limit_decimal: amount('累计核销上限'),
    include_historical: z.boolean(),
    enabled: z.boolean(),
  })
  .superRefine((value, ctx) => {
    const seconds = value.age_value * ageUnitMultipliers[value.age_unit]
    if (seconds > 2_147_483_647) {
      ctx.addIssue({
        code: 'custom',
        path: ['age_value'],
        message: '挂起时长超出允许上限',
      })
    }
  })

function SavedResult({ value }: { value: SavedLimit }) {
  return (
    <DetailList
      items={[
        {
          label: '已保存的核销上限',
          value: <Amount atoms={value.limit_atoms} currency={value.currency} />,
        },
        {
          label: '累计已核销',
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
    { accessorKey: 'currency', header: '上游币种' },
    {
      accessorKey: 'limit_atoms',
      header: '核销额度上限',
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
      header: '已核销风险额',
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
      title='自动核销风险总额度'
      description='按上游币种控制「超时挂账自动豁免/释放」的累计风控赔付上限（并非月度采购预算）。设为 0 可禁止该币种自动核销。'
    >
      <QueryContent query={query}>
        {({ items }) => (
          <DataGrid
            rows={items}
            columns={columns}
            getRowId={(item) => item.currency}
            emptyText='暂未配置自动核销额度'
          />
        )}
      </QueryContent>
      <ApiForm
        key={editing ? `${editing.currency}:${editing.limit_atoms}` : 'new'}
        schema={budgetSchema}
        defaultValues={{
          currency: editing?.currency ?? '',
          limit_decimal: editing ? atomsToDecimal(editing.limit_atoms) : '',
        }}
        submitText='保存额度'
        successText='自动核销额度已保存'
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
              label='核销额度上限'
              description='可以为 0（禁止自动释放挂起预扣）。'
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
            · {row.original.supplier_currency} · 挂起满{' '}
            {formatAgeSeconds(row.original.age_seconds)}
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
      header: '已核销 / 上限',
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

  const initialAge = editing
    ? decomposeAgeSeconds(editing.age_seconds)
    : { age_value: 1, age_unit: 'days' as const }

  return (
    <SectionCard
      title='超时挂账自动核销策略'
      description='按计费账户、渠道与上游币种设置规则：待对账请求挂起超过设定时长且单笔未超上限时，系统自动释放客户预扣并扣减核销额度。'
    >
      <QueryContent query={query}>
        {({ items }) => (
          <DataGrid
            rows={items}
            columns={columns}
            getRowId={(item) => item.id}
            emptyText='暂未配置自动核销策略'
          />
        )}
      </QueryContent>
      <ApiForm
        key={
          editing
            ? `${editing.id}:${editing.limit_atoms}:${editing.enabled}:${editing.age_seconds}`
            : 'new'
        }
        schema={policySchema}
        defaultValues={{
          billing_account_id: editing?.billing_account_id ?? '',
          channel_id: editing?.channel_id ?? '',
          supplier_currency: editing?.supplier_currency ?? '',
          age_value: initialAge.age_value,
          age_unit: initialAge.age_unit,
          max_customer_decimal: editing
            ? atomsToDecimal(editing.max_customer_atoms)
            : '',
          limit_decimal: editing ? atomsToDecimal(editing.limit_atoms) : '',
          include_historical: editing?.include_historical ?? false,
          enabled: editing?.enabled ?? false,
        }}
        submitText='保存策略'
        successText='自动核销策略已保存'
        refresh={['reconciliation-cases', 'reconciliation-policies']}
        onSubmit={async ({
          billing_account_id,
          age_value,
          age_unit,
          ...values
        }) => {
          const { data, pending } = await financeApi.saveReconciliationPolicy({
            ...values,
            age_seconds: age_value * ageUnitMultipliers[age_unit],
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
            <div className='grid grid-cols-[1fr_6rem] gap-2'>
              <NumberField
                control={control}
                name='age_value'
                label='最短挂起时长'
              />
              <SelectField
                control={control}
                name='age_unit'
                label='单位'
                options={ageUnitOptions}
              />
            </div>
            <TextField
              control={control}
              name='max_customer_decimal'
              label='单笔客户金额上限'
              description='超过此预扣金额的请求不会自动释放，需人工对账。'
            />
            <TextField
              control={control}
              name='limit_decimal'
              label='累计核销上限'
              description='本条策略可累计自动释放的上游风险总额。'
            />
            <SwitchField
              control={control}
              name='include_historical'
              label='包含策略生效前的历史挂账'
            />
            <SwitchField control={control} name='enabled' label='启用策略' />
          </>
        )}
      </ApiForm>
      {saved && <SavedResult value={saved} />}
    </SectionCard>
  )
}
