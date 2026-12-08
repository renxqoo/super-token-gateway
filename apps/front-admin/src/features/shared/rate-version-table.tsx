import { useState } from 'react'
import type { ColumnDef } from '@tanstack/react-table'
import type { WriteResult } from '@/api/http'
import { formatDateTime } from '@/lib/datetime'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { StatusBadge } from '@/components/display/status-badge'
import { ConfirmAction } from '@/components/form'
import { DataGrid } from '@/components/resource-table'
import {
  rateVersionStates,
  useRateClock,
  type RateWindow,
} from './rate-versions'

type Row = RateWindow & {
  id: string
  base_currency: string
  quote_currency?: string
}

export function RateVersionTable<T extends Row>({
  rows,
  columns,
  cancel,
  refresh,
  emptyText,
}: {
  rows: T[]
  columns: ColumnDef<T>[]
  cancel: (id: string) => Promise<WriteResult<unknown>>
  refresh: string[]
  emptyText: string
}) {
  const [view, setView] = useState('ACTIVE')
  const [selected, setSelected] = useState<T | null>(null)
  const states = rateVersionStates(rows, useRateClock(rows))
  const visible = rows.filter(({ id }) => {
    const state = states.get(id)
    return view === 'HISTORY'
      ? state !== 'ACTIVE' && state !== 'SCHEDULED'
      : view === state
  })
  const display: ColumnDef<T>[] = [
    ...columns,
    {
      id: 'version-state',
      header: '版本状态',
      cell: ({ row }) => (
        <StatusBadge domain='rateVersion' value={states.get(row.original.id)} />
      ),
    },
  ]
  if (view === 'SCHEDULED')
    display.push({
      id: 'actions',
      header: '操作',
      cell: ({ row }) => (
        <Button
          size='sm'
          variant='outline'
          onClick={() => setSelected(row.original)}
        >
          撤销预约
        </Button>
      ),
    })
  if (view === 'HISTORY')
    display.push({
      id: 'cancelled-at',
      header: '撤销时间',
      cell: ({ row }) => formatDateTime(row.original.cancelled_at),
    })
  return (
    <>
      <Tabs value={view} onValueChange={setView}>
        <TabsList aria-label='版本视图'>
          <TabsTrigger value='ACTIVE'>当前版本</TabsTrigger>
          <TabsTrigger value='SCHEDULED'>待生效</TabsTrigger>
          <TabsTrigger value='HISTORY'>历史版本</TabsTrigger>
        </TabsList>
        <TabsContent value={view}>
          <DataGrid
            rows={visible}
            columns={display}
            getRowId={(row) => row.id}
            emptyText={
              view === 'ACTIVE'
                ? emptyText
                : view === 'SCHEDULED'
                  ? '暂无待生效版本'
                  : '暂无历史版本'
            }
          />
        </TabsContent>
      </Tabs>
      {selected && (
        <ConfirmAction
          title='撤销预约'
          description={`确认撤销 ${selected.base_currency} → ${selected.quote_currency ?? 'POINTS'} 原定于 ${formatDateTime(selected.effective_from)} 生效的版本？撤销后可在历史版本中查看。`}
          confirmText='确认撤销'
          successText='预约已撤销'
          destructive
          refresh={refresh}
          onConfirm={() => cancel(selected.id)}
          onClose={() => setSelected(null)}
        />
      )}
    </>
  )
}
