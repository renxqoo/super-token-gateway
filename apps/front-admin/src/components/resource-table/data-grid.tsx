import { type ReactNode, useState } from 'react'
import {
  type ColumnDef,
  type VisibilityState,
  flexRender,
  getCoreRowModel,
  useReactTable,
} from '@tanstack/react-table'
import { cn } from '@/lib/utils'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { DataTableViewOptions } from '@/components/data-table'

type DataGridProps<Row> = {
  rows: Row[]
  columns: ColumnDef<Row>[]
  getRowId: (row: Row) => string
  loading?: boolean
  stale?: boolean
  emptyText?: string
  toolbar?: ReactNode
  columnOptions?: boolean
}

const skeletonRows = ['a', 'b', 'c', 'd', 'e']

export function DataGrid<Row>({
  rows,
  columns,
  getRowId,
  loading = false,
  stale = false,
  emptyText = '暂无数据',
  toolbar,
  columnOptions = false,
}: DataGridProps<Row>) {
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({})
  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable({
    data: rows,
    columns,
    getRowId,
    state: { columnVisibility },
    onColumnVisibilityChange: setColumnVisibility,
    getCoreRowModel: getCoreRowModel(),
  })
  const visibleColumns = table.getVisibleLeafColumns()

  return (
    <div className='space-y-3'>
      {(toolbar || columnOptions) && (
        <div className='flex flex-wrap items-end justify-between gap-3'>
          <div className='min-w-0 flex-1'>{toolbar}</div>
          {columnOptions && <DataTableViewOptions table={table} />}
        </div>
      )}
      <div
        className={cn(
          'overflow-hidden rounded-md border transition-opacity',
          stale && 'opacity-60'
        )}
        aria-busy={loading || stale}
      >
        <Table>
          <TableHeader>
            {table.getHeaderGroups().map((group) => (
              <TableRow key={group.id}>
                {group.headers.map((header) => (
                  <TableHead
                    key={header.id}
                    className={header.column.columnDef.meta?.className}
                  >
                    {flexRender(
                      header.column.columnDef.header,
                      header.getContext()
                    )}
                  </TableHead>
                ))}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {loading &&
              skeletonRows.map((row) => (
                <TableRow key={row}>
                  {visibleColumns.map((column) => (
                    <TableCell key={column.id}>
                      <Skeleton className='h-5 w-full min-w-12' />
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            {!loading &&
              table.getRowModel().rows.map((row) => (
                <TableRow key={row.id}>
                  {row.getVisibleCells().map((cell) => (
                    <TableCell
                      key={cell.id}
                      className={cell.column.columnDef.meta?.className}
                    >
                      {flexRender(
                        cell.column.columnDef.cell,
                        cell.getContext()
                      )}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            {!loading && rows.length === 0 && (
              <TableRow>
                <TableCell
                  colSpan={visibleColumns.length}
                  className='h-24 text-center text-muted-foreground'
                >
                  {emptyText}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}
