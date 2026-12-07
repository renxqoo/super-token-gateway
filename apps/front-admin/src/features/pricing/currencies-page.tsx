import { useState } from 'react'
import { z } from 'zod'
import { useQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { currenciesApi } from '@/api'
import { Plus } from 'lucide-react'
import { type Currency } from '@/api/currencies'
import { optionalText, requiredText } from '@/lib/validation'
import { Button } from '@/components/ui/button'
import { ConfirmAction, FormDialog, TextField } from '@/components/form'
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
})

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
          ? `更新 ${currency.code} 的名称和显示符号。`
          : '输入 3–8 位英文字母作为代码。保存后代码固定。'
      }
      schema={currencyFormSchema}
      defaultValues={{
        code: currency?.code ?? '',
        name: currency?.name ?? '',
        symbol: currency?.symbol ?? '',
      }}
      successText={currency ? '币种已更新' : '币种已新增'}
      refresh={['currencies']}
      onSubmit={({ code, name, symbol }) => {
        const details = { name, symbol: symbol ?? null }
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
      description='维护后台币种选择器中的代码、名称和符号。'
      actions={
        <Button onClick={() => setDialog({ type: 'create' })}>
          <Plus /> 新增币种
        </Button>
      }
    >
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
