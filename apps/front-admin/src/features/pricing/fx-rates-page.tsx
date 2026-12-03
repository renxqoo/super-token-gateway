import { useState } from 'react'
import { z } from 'zod'
import { useQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { parityApi } from '@/api'
import { Plus } from 'lucide-react'
import { type JsonObject } from '@/api/shared'
import {
  formatDateTime,
  isoToLocalInput,
  localInputToIso,
} from '@/lib/datetime'
import { currencySchema, optionalDateTime } from '@/lib/validation'
import { Button } from '@/components/ui/button'
import { CopyableText } from '@/components/display/copyable-text'
import { FormDialog, TextField } from '@/components/form'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { DataGrid } from '@/components/resource-table'

type FxRateRow = {
  id: string
  base_currency: string
  quote_currency: string
  rate_numerator: string
  rate_denominator: string
  effective_from: string
  effective_to: string | null
  created_at?: string
}

const positiveIntPattern = /^[1-9][0-9]{0,37}$/

const fxRateSchema = z.object({
  base_currency: currencySchema,
  quote_currency: currencySchema,
  rate_numerator: z
    .string()
    .trim()
    .regex(positiveIntPattern, '分子必须是正整数'),
  rate_denominator: z
    .string()
    .trim()
    .regex(positiveIntPattern, '分母必须是正整数'),
  effective_from: z.string().transform((value, ctx) => {
    const iso = localInputToIso(value)
    if (iso) return iso
    ctx.addIssue({ code: 'custom', message: '请填写有效的生效时间' })
    return z.NEVER
  }),
  effective_to: optionalDateTime,
})

function formatRatio(numerator: string, denominator: string) {
  const num = Number(numerator)
  const den = Number(denominator)
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) {
    return `${numerator} / ${denominator}`
  }
  return `${(num / den).toFixed(6).replace(/\.?0+$/, '')}（${numerator}/${denominator}）`
}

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
    created_at: typeof raw.created_at === 'string' ? raw.created_at : undefined,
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
      formatRatio(row.original.rate_numerator, row.original.rate_denominator),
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
  return (
    <FormDialog
      title='新增汇率版本'
      description='用于多币种成本换算与毛利计算。例如 USD → CNY 为 7.25 时可填写分子 725、分母 100。'
      wide
      schema={fxRateSchema}
      defaultValues={{
        base_currency: 'USD',
        quote_currency: 'CNY',
        rate_numerator: '725',
        rate_denominator: '100',
        effective_from: isoToLocalInput(new Date().toISOString()),
        effective_to: '',
      }}
      submitText='保存汇率'
      successText='汇率版本已创建'
      refresh={['fx-rates']}
      onSubmit={(values) =>
        parityApi.upsertFxRate({
          base_currency: values.base_currency,
          quote_currency: values.quote_currency,
          rate_numerator: values.rate_numerator,
          rate_denominator: values.rate_denominator,
          effective_from: values.effective_from,
          ...(values.effective_to ? { effective_to: values.effective_to } : {}),
        })
      }
      onClose={onClose}
    >
      {({ control }) => (
        <>
          <TextField
            control={control}
            name='base_currency'
            label='基础币种（如 USD）'
          />
          <TextField
            control={control}
            name='quote_currency'
            label='目标币种（如 CNY）'
          />
          <TextField control={control} name='rate_numerator' label='汇率分子' />
          <TextField
            control={control}
            name='rate_denominator'
            label='汇率分母'
          />
          <TextField
            control={control}
            name='effective_from'
            label='生效时间'
            type='datetime-local'
          />
          <TextField
            control={control}
            name='effective_to'
            label='失效时间（选填）'
            type='datetime-local'
          />
        </>
      )}
    </FormDialog>
  )
}

export function FxRatesPage() {
  const [creating, setCreating] = useState(false)
  const [baseCurrency, setBaseCurrency] = useState('')
  const [quoteCurrency, setQuoteCurrency] = useState('')
  const queryParams = {
    base_currency: baseCurrency.trim().toUpperCase() || undefined,
    quote_currency: quoteCurrency.trim().toUpperCase() || undefined,
  }
  const query = useQuery({
    queryKey: ['fx-rates', queryParams],
    queryFn: () => parityApi.listFxRates(queryParams),
  })

  return (
    <PageLayout
      title='汇率管理'
      description='维护多币种精确有理数汇率版本，用于跨币种计费与上游成本毛利换算。'
      actions={
        <Button onClick={() => setCreating(true)}>
          <Plus /> 新增汇率
        </Button>
      }
    >
      <div className='flex flex-wrap gap-2'>
        <input
          className='h-9 w-36 rounded-md border bg-background px-3 text-sm'
          placeholder='基础币种（如 USD）'
          aria-label='筛选基础币种'
          value={baseCurrency}
          onChange={(event) => setBaseCurrency(event.target.value)}
        />
        <input
          className='h-9 w-36 rounded-md border bg-background px-3 text-sm'
          placeholder='目标币种（如 CNY）'
          aria-label='筛选目标币种'
          value={quoteCurrency}
          onChange={(event) => setQuoteCurrency(event.target.value)}
        />
      </div>
      <QueryContent query={query}>
        {({ items }) => (
          <DataGrid
            rows={items.map(asFxRate)}
            columns={columns}
            getRowId={(row) => row.id}
            emptyText='暂无汇率版本'
          />
        )}
      </QueryContent>
      {creating && <CreateFxRateDialog onClose={() => setCreating(false)} />}
    </PageLayout>
  )
}
