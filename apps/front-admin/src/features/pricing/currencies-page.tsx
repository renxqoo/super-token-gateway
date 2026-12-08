import { useState } from 'react'
import { z } from 'zod'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { currenciesApi } from '@/api'
import { Plus } from 'lucide-react'
import { type Currency } from '@/api/currencies'
import { optionalText, requiredText } from '@/lib/validation'
import { Button } from '@/components/ui/button'
import {
  ConfirmAction,
  FormDialog,
  SelectField,
  TextField,
} from '@/components/form'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { DataGrid, RowActions } from '@/components/resource-table'

const currencyFormSchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{3,8}$/, '币种代码应为 3–8 位英文字母')
    .toUpperCase(),
  name: requiredText('币种名称', 80),
  symbol: optionalText('显示符号', 16),
  minor_digits: z.enum(['0', '1', '2', '3', '4']).transform(Number),
})

const minorDigitOptions = [
  { value: '0', label: '0 位（如 JPY）' },
  { value: '1', label: '1 位' },
  { value: '2', label: '2 位（如 CNY、USD）' },
  { value: '3', label: '3 位（如 KWD）' },
  { value: '4', label: '4 位' },
]

function CurrencyDialog({
  currency,
  onClose,
}: {
  currency?: Currency
  onClose: () => void
}) {
  return (
    <FormDialog
      title={currency ? '编辑币种' : '新增币种'}
      description={
        currency
          ? `更新 ${currency.code} 的名称、显示符号和最小货币单位。`
          : '输入 3–8 位英文字母作为代码。保存后代码固定。'
      }
      schema={currencyFormSchema}
      defaultValues={{
        code: currency?.code ?? '',
        name: currency?.name ?? '',
        symbol: currency?.symbol ?? '',
        minor_digits: String(currency?.minor_digits ?? 2) as '2',
      }}
      successText={currency ? '币种已更新' : '币种已新增'}
      refresh={['currencies']}
      onSubmit={({ code, name, symbol, minor_digits }) => {
        const details = { name, symbol: symbol ?? null, minor_digits }
        return currency
          ? currenciesApi.update(currency.code, details)
          : currenciesApi.create({ code, ...details })
      }}
      onClose={onClose}
    >
      {({ control }) => (
        <>
          <TextField
            control={control}
            name='code'
            label='币种代码'
            disabled={Boolean(currency)}
            placeholder='如 EUR'
          />
          <TextField control={control} name='name' label='币种名称' />
          <TextField control={control} name='symbol' label='显示符号（选填）' />
          <SelectField
            control={control}
            name='minor_digits'
            label='最小货币单位小数位'
            description='积分收款金额按此位数以最小货币单位计。币种被积分商品使用后不能再修改。'
            options={minorDigitOptions}
          />
        </>
      )}
    </FormDialog>
  )
}

export function CurrenciesPage() {
  const [dialog, setDialog] = useState<
    { type: 'create' } | { type: 'edit' | 'delete'; currency: Currency } | null
  >(null)
  const query = useQuery({
    queryKey: ['currencies'],
    queryFn: currenciesApi.list,
  })
  const columns: ColumnDef<Currency>[] = [
    { accessorKey: 'code', header: '币种代码' },
    { accessorKey: 'name', header: '币种名称' },
    {
      accessorKey: 'symbol',
      header: '显示符号',
      cell: ({ row }) => row.original.symbol ?? '—',
    },
    {
      accessorKey: 'minor_digits',
      header: '小数位',
      cell: ({ row }) => `${row.original.minor_digits} 位`,
    },
    {
      id: 'actions',
      cell: ({ row: { original: currency } }) => (
        <RowActions
          actions={[
            {
              label: '编辑',
              onSelect: () => setDialog({ type: 'edit', currency }),
            },
            {
              label: '删除',
              destructive: true,
              onSelect: () => setDialog({ type: 'delete', currency }),
            },
          ]}
        />
      ),
    },
  ]

  return (
    <PageLayout
      title='币种管理'
      description='维护后台币种选择器中的代码、名称、符号，以及积分收款使用的最小货币单位。'
      actions={
        <Button onClick={() => setDialog({ type: 'create' })}>
          <Plus /> 新增币种
        </Button>
      }
    >
      <section
        aria-label='系统内置积分'
        className='flex flex-wrap items-center justify-between gap-3 rounded-md border p-4'
      >
        <div>
          <h2 className='font-medium'>POINTS · 系统内置积分</h2>
          <p className='text-sm text-muted-foreground'>
            积分账户的计量单位，由系统维护。下方列出可维护的法币。
          </p>
        </div>
        <Link
          to='/pricing/points'
          search={{ tab: 'anchors' } as never}
          className='text-sm font-medium underline'
        >
          在积分商品与锚定价维护兑换价
        </Link>
      </section>
      <QueryContent query={query}>
        {({ items }) => (
          <DataGrid
            rows={items}
            columns={columns}
            getRowId={(row) => row.code}
            emptyText='暂无币种'
          />
        )}
      </QueryContent>
      {(dialog?.type === 'create' || dialog?.type === 'edit') && (
        <CurrencyDialog
          currency={dialog.type === 'edit' ? dialog.currency : undefined}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.type === 'delete' && (
        <ConfirmAction
          title='删除币种'
          description={`将 ${dialog.currency.code}（${dialog.currency.name}）从币种目录中移除。`}
          confirmText='删除'
          successText='币种已删除'
          destructive
          refresh={['currencies']}
          onConfirm={() => currenciesApi.remove(dialog.currency.code)}
          onClose={() => setDialog(null)}
        />
      )}
    </PageLayout>
  )
}
