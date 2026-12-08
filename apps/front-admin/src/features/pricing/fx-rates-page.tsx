import { useState } from 'react'
import { z } from 'zod'
import { useQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { parityApi } from '@/api'
import { Plus } from 'lucide-react'
import { type JsonObject } from '@/api/shared'
import { formatDateTime } from '@/lib/datetime'
import { formatFxRate, fxRateSchema } from '@/lib/ratio'
import { currencySchema, optionalDateTime } from '@/lib/validation'
import { Button } from '@/components/ui/button'
import { CopyableText } from '@/components/display/copyable-text'
import { FormDialog, TextField } from '@/components/form'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import {
  CurrencyField,
  CurrencySelect,
} from '@/features/shared/currency-select'
import { RateVersionTable } from '@/features/shared/rate-version-table'
import { useIntentId } from '@/features/shared/use-intent-id'

type FxRateRow = {
  id: string
  base_currency: string
  quote_currency: string
  rate_numerator: string
  rate_denominator: string
  effective_from: string
  effective_to: string | null
  cancelled_at?: string
}

const fxRateFormSchema = z.object({
  base_currency: currencySchema,
  quote_currency: currencySchema,
  rate: fxRateSchema,
  effective_from: optionalDateTime,
  effective_to: optionalDateTime,
})

function asFxRate(raw: JsonObject): FxRateRow {
  return {
    id: String(raw.id ?? ''),
    base_currency: String(raw.base_currency ?? ''),
    quote_currency: String(raw.quote_currency ?? ''),
    rate_numerator: String(raw.rate_numerator ?? '1'),
    rate_denominator: String(raw.rate_denominator ?? '1'),
    effective_from: String(raw.effective_from ?? ''),
    effective_to:
      typeof raw.effective_to === 'string' ? raw.effective_to : null,
    ...(typeof raw.cancelled_at === 'string'
      ? { cancelled_at: raw.cancelled_at }
      : {}),
  }
}

const columns: ColumnDef<FxRateRow>[] = [
  {
    id: 'pair',
    header: '币种对',
    cell: ({ row }) =>
      `${row.original.base_currency} → ${row.original.quote_currency}`,
  },
  {
    id: 'rate',
    header: '汇率',
    cell: ({ row }) =>
      formatFxRate(row.original.rate_numerator, row.original.rate_denominator),
  },
  {
    accessorKey: 'effective_from',
    header: '生效时间',
    cell: ({ row }) => formatDateTime(row.original.effective_from),
  },
  {
    accessorKey: 'effective_to',
    header: '失效时间',
    cell: ({ row }) => formatDateTime(row.original.effective_to),
  },
  {
    accessorKey: 'id',
    header: '版本 ID',
    cell: ({ row }) => <CopyableText value={row.original.id} />,
  },
]

function CreateFxRateDialog({ onClose }: { onClose: () => void }) {
  const intent = useIntentId()
  return (
    <FormDialog
      title='新增汇率版本'
      description='用于多币种成本换算与毛利计算。'
      wide
      schema={fxRateFormSchema}
      defaultValues={{
        base_currency: '',
        quote_currency: '',
        rate: '',
        effective_from: '',
        effective_to: '',
      }}
      submitText='保存汇率'
      successText='汇率版本已创建'
      refresh={['fx-rates']}
      onSubmit={(values) =>
        parityApi.upsertFxRate({
          id: intent.idFor(values),
          base_currency: values.base_currency,
          quote_currency: values.quote_currency,
          rate_numerator: values.rate.numerator,
          rate_denominator: values.rate.denominator,
          ...(values.effective_from
            ? { effective_from: values.effective_from }
            : {}),
          ...(values.effective_to ? { effective_to: values.effective_to } : {}),
        })
      }
      onClose={onClose}
    >
      {({ control, watch }) => {
        const [base, quote] = watch(['base_currency', 'quote_currency'])
        return (
          <>
            <CurrencyField
              control={control}
              name='base_currency'
              label='基础币种'
            />
            <CurrencyField
              control={control}
              name='quote_currency'
              label='目标币种'
            />
            <TextField
              control={control}
              name='rate'
              label='汇率'
              inputMode='decimal'
              placeholder='例如 6.67'
              description={
                base && quote
                  ? `填写 1 ${base} 可兑换的 ${quote} 数量。`
                  : '例如 USD → CNY 填写 6.67，表示 1 USD 可兑换 6.67 CNY。'
              }
            />
            <TextField
              control={control}
              name='effective_from'
              label='生效时间'
              description='留空立即生效，选择未来时间可预约生效。'
              type='datetime-local'
            />
            <TextField
              control={control}
              name='effective_to'
              label='失效时间（选填）'
              type='datetime-local'
            />
          </>
        )
      }}
    </FormDialog>
  )
}

export function FxRatesPage() {
  const [creating, setCreating] = useState(false)
  const [baseCurrency, setBaseCurrency] = useState('')
  const [quoteCurrency, setQuoteCurrency] = useState('')
  const queryParams = {
    base_currency: baseCurrency || undefined,
    quote_currency: quoteCurrency || undefined,
  }
  const query = useQuery({
    queryKey: ['fx-rates', queryParams],
    queryFn: () => parityApi.listFxRates(queryParams),
  })
  const existingCodes = (query.data?.items ?? []).flatMap((item) => [
    String(item.base_currency ?? ''),
    String(item.quote_currency ?? ''),
  ])

  return (
    <PageLayout
      title='汇率管理'
      description='维护法币之间的汇率，用于跨币种计费和上游成本换算。'
      actions={
        <Button onClick={() => setCreating(true)}>
          <Plus /> 新增汇率
        </Button>
      }
    >
      <div className='flex flex-wrap gap-2'>
        <CurrencySelect
          className='w-48'
          aria-label='筛选基础币种'
          emptyLabel='全部基础币种'
          existingCodes={existingCodes}
          value={baseCurrency}
          onValueChange={setBaseCurrency}
        />
        <CurrencySelect
          className='w-48'
          aria-label='筛选目标币种'
          emptyLabel='全部目标币种'
          existingCodes={existingCodes}
          value={quoteCurrency}
          onValueChange={setQuoteCurrency}
        />
      </div>
      <QueryContent query={query}>
        {({ items }) => (
          <RateVersionTable
            rows={items.map(asFxRate)}
            columns={columns}
            cancel={parityApi.cancelFxRate}
            refresh={['fx-rates']}
            emptyText='暂无汇率版本'
          />
        )}
      </QueryContent>
      {creating && <CreateFxRateDialog onClose={() => setCreating(false)} />}
    </PageLayout>
  )
}
