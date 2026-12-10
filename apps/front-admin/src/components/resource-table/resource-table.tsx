import { type ReactNode } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { RefreshCw } from 'lucide-react'
import {
  toPageQuery,
  toPageView,
  type OffsetPage,
  type PageQuery,
} from '@/api/pagination'
import { defaultPageSize } from '@/lib/list-search'
import { useListState } from '@/hooks/use-list-state'
import { Button } from '@/components/ui/button'
import { ErrorAlert } from '@/components/display/error-alert'
import { DataGrid } from './data-grid'
import { FilterBar, type FilterField } from './filter-bar'
import { Pager } from './pager'

type FilterValues = { [key: string]: string | number | undefined }

export type RowFilterField<Row> = FilterField & {
  knownValuesFromRows?: (rows: Row[]) => readonly string[]
}

type ResourceTableProps<Row> = {
  resource: string
  fetchPage: (query: PageQuery & FilterValues) => Promise<OffsetPage<Row>>
  columns: ColumnDef<Row>[]
  getRowId: (row: Row) => string
  filters?: RowFilterField<Row>[]
  toolbarActions?: (
    rows: Row[],
    filters: Record<string, string | undefined>
  ) => ReactNode
  emptyText?: string
}

const noFilters: FilterField[] = []

function readFilters(
  fields: FilterField[],
  search: Record<string, unknown>
): Record<string, string | undefined> {
  return Object.fromEntries(
    fields.map(({ key }) => [
      key,
      typeof search[key] === 'string' ? search[key] : undefined,
    ])
  )
}

export function ResourceTable<Row>({
  resource,
  fetchPage,
  columns,
  getRowId,
  filters = noFilters,
  toolbarActions,
  emptyText,
}: ResourceTableProps<Row>) {
  const { search, updateSearch } = useListState()
  const page = search.page ?? 1
  const pageSize = search.pageSize ?? defaultPageSize
  const filterValues = readFilters(filters, search)
  const query = useQuery({
    queryKey: [resource, 'list', page, pageSize, filterValues],
    queryFn: () =>
      fetchPage({ ...filterValues, ...toPageQuery(page, pageSize) }),
    placeholderData: keepPreviousData,
  })
  const view = toPageView(query.data ?? { items: [] }, page, pageSize)

  return (
    <div className='space-y-4'>
      {query.data?.catalogStale && (
        <p role='alert'>网关目录暂不可用，显示本地已保存的配置。</p>
      )}
      {query.isError && (
        <ErrorAlert error={query.error} onRetry={() => void query.refetch()} />
      )}
      <DataGrid
        rows={view.rows}
        columns={columns}
        getRowId={getRowId}
        loading={query.isPending}
        stale={query.isPlaceholderData}
        emptyText={query.isError ? '加载失败' : emptyText}
        columnOptions
        toolbar={
          <div className='flex flex-wrap items-end gap-3'>
            {filters.length > 0 && (
              <FilterBar
                fields={filters.map(({ knownValuesFromRows, ...field }) =>
                  knownValuesFromRows
                    ? { ...field, knownValues: knownValuesFromRows(view.rows) }
                    : field
                )}
                value={search}
                onApply={(patch) => updateSearch({ ...patch, page: undefined })}
              />
            )}
            <Button
              size='sm'
              variant='outline'
              disabled={query.isFetching}
              onClick={() => void query.refetch()}
            >
              <RefreshCw className={query.isFetching ? 'animate-spin' : ''} />
              刷新
            </Button>
            {toolbarActions?.(view.rows, filterValues)}
          </div>
        }
      />
      <Pager
        page={page}
        pageSize={pageSize}
        hasNext={view.hasNext}
        total={view.total}
        onChange={updateSearch}
      />
    </div>
  )
}
