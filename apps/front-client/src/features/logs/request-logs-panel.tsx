import { useMemo, useState } from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { marketplaceApi, observabilityApi } from '@/api'
import { operations } from '@gateway/ai/values'
import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { ErrorAlert } from '@gateway/console-ui/display/error-alert'
import { TagList } from '@gateway/console-ui/display/tag-list'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { cn } from '@gateway/console-ui/lib/utils'
import { DataGrid } from '@gateway/console-ui/table'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import { Input } from '@gateway/console-ui/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { RotateCcw, Search } from 'lucide-react'
import {
  type ClientRequestLog,
  type RequestLogCursor,
} from '@/api/observability'
import { formatOperationLabel } from '@/lib/operations'
import { useWorkspace } from '@/hooks/use-workspace'
import { httpStatusToneClass } from './log-status-tone'
import { RequestLogDetailSheet } from './request-log-detail-sheet'

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type ActiveLogFilters = {
  model?: string
  operation?: string
  status?: number
  error_code?: string
  request_id?: string
}

export function RequestLogsPanel({ orgId }: { orgId: string }) {
  const workspace = useWorkspace()
  const [modelSelect, setModelSelect] = useState('ALL')
  const [operationSelect, setOperationSelect] = useState('ALL')
  const [statusInput, setStatusInput] = useState('')
  const [errorCodeInput, setErrorCodeInput] = useState('')
  const [requestIdInput, setRequestIdInput] = useState('')
  const [filterError, setFilterError] = useState<string | null>(null)
  const [applied, setApplied] = useState<ActiveLogFilters>({})
  const [selectedRequestId, setSelectedRequestId] = useState<string | null>(
    null
  )

  const modelsQuery = useQuery({
    queryKey: ['client-models', workspace.currency],
    queryFn: () => marketplaceApi.listModels({ currency: workspace.currency }),
  })

  const activeFilters = useMemo<ActiveLogFilters>(
    () => ({
      ...(modelSelect !== 'ALL' ? { model: modelSelect } : {}),
      ...(operationSelect !== 'ALL' ? { operation: operationSelect } : {}),
      ...applied,
    }),
    [modelSelect, operationSelect, applied]
  )

  const logsQuery = useInfiniteQuery({
    queryKey: ['client-request-logs', orgId, activeFilters],
    initialPageParam: null as RequestLogCursor | null,
    queryFn: ({ pageParam }) =>
      observabilityApi.listRequestLogs(orgId, {
        limit: 50,
        ...activeFilters,
        ...(pageParam
          ? {
              before_started_at: pageParam.before_started_at,
              before_id: pageParam.before_id,
            }
          : {}),
      }),
    getNextPageParam: (lastPage) => lastPage.next_cursor ?? undefined,
  })

  const rows = useMemo(
    () => logsQuery.data?.pages.flatMap((page) => page.items) ?? [],
    [logsQuery.data]
  )

  function handleApplyFilters(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const next: ActiveLogFilters = {}
    const trimmedStatus = statusInput.trim()
    if (trimmedStatus) {
      if (!/^[1-5][0-9]{2}$/.test(trimmedStatus)) {
        setFilterError('HTTP 状态码需为 100–599 的三位整数')
        return
      }
      next.status = Number(trimmedStatus)
    }
    const trimmedErr = errorCodeInput.trim()
    if (trimmedErr) next.error_code = trimmedErr
    const trimmedReqId = requestIdInput.trim()
    if (trimmedReqId) {
      if (!uuidPattern.test(trimmedReqId)) {
        setFilterError('请求 ID 须为有效的 UUID 格式')
        return
      }
      next.request_id = trimmedReqId
    }
    setFilterError(null)
    setApplied(next)
  }

  function handleReset() {
    setModelSelect('ALL')
    setOperationSelect('ALL')
    setStatusInput('')
    setErrorCodeInput('')
    setRequestIdInput('')
    setFilterError(null)
    setApplied({})
  }

  const columns: ColumnDef<ClientRequestLog>[] = [
    {
      accessorKey: 'started_at',
      header: '时间',
      cell: ({ row }) => formatDateTime(row.original.started_at),
    },
    {
      accessorKey: 'request_id',
      header: '请求 ID',
      cell: ({ row }) => (
        <CopyableText
          value={row.original.request_id}
          className='font-mono text-xs'
        />
      ),
    },
    {
      accessorKey: 'model_public_id',
      header: '模型',
      cell: ({ row }) => (
        <span className='font-mono text-xs'>
          {row.original.model_public_id}
        </span>
      ),
    },
    {
      accessorKey: 'operation',
      header: '操作',
      cell: ({ row }) => (
        <span className='text-xs'>
          {formatOperationLabel(row.original.operation)}
        </span>
      ),
    },
    {
      accessorKey: 'http_status',
      header: '状态码',
      cell: ({ row }) => (
        <Badge
          variant='outline'
          className={cn(
            'font-mono',
            httpStatusToneClass(row.original.http_status)
          )}
        >
          {row.original.http_status}
        </Badge>
      ),
    },
    {
      id: 'latency',
      header: '耗时 / TTFT',
      cell: ({ row }) => (
        <span className='font-mono text-xs'>
          {row.original.duration_ms} ms
          {row.original.ttft_ms !== null ? ` / ${row.original.ttft_ms} ms` : ''}
        </span>
      ),
    },
    {
      id: 'attempts',
      header: '尝试',
      cell: ({ row }) => (
        <Badge variant='secondary' className='font-mono text-xs'>
          {row.original.attempts.length} 次
        </Badge>
      ),
    },
    {
      accessorKey: 'error_code',
      header: '错误码',
      cell: ({ row }) =>
        row.original.error_code ? (
          <code className='font-mono text-xs text-destructive'>
            {row.original.error_code}
          </code>
        ) : (
          <span className='text-xs text-muted-foreground'>—</span>
        ),
    },
    {
      accessorKey: 'tags',
      header: '标签',
      cell: ({ row }) => <TagList values={row.original.tags} />,
    },
    {
      id: 'detail',
      cell: ({ row }) => (
        <Button
          size='sm'
          variant='ghost'
          onClick={() => setSelectedRequestId(row.original.request_id)}
        >
          排障详情
        </Button>
      ),
    },
  ]

  return (
    <div className='space-y-4'>
      <form
        onSubmit={handleApplyFilters}
        className='flex flex-wrap items-center gap-2'
      >
        <Select value={modelSelect} onValueChange={setModelSelect}>
          <SelectTrigger className='w-48' aria-label='按模型筛选'>
            <SelectValue placeholder='全部模型' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='ALL'>全部模型</SelectItem>
            {(modelsQuery.data?.items ?? []).map((item) => (
              <SelectItem key={item.id} value={item.public_id}>
                {item.public_id}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={operationSelect} onValueChange={setOperationSelect}>
          <SelectTrigger className='w-52' aria-label='按操作筛选'>
            <SelectValue placeholder='全部操作' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='ALL'>全部操作</SelectItem>
            {operations.map((op) => (
              <SelectItem key={op} value={op}>
                {formatOperationLabel(op)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Input
          aria-label='HTTP 状态码'
          placeholder='状态码（如 200 / 429）'
          value={statusInput}
          onChange={(event) => setStatusInput(event.target.value)}
          className='w-40'
        />
        <Input
          aria-label='错误码'
          placeholder='错误码（如 upstream_timeout）'
          value={errorCodeInput}
          onChange={(event) => setErrorCodeInput(event.target.value)}
          className='w-48'
        />
        <Input
          aria-label='请求 ID'
          placeholder='请求 ID（UUID）'
          value={requestIdInput}
          onChange={(event) => setRequestIdInput(event.target.value)}
          className='w-64 font-mono text-xs'
        />
        <Button type='submit' size='sm'>
          <Search className='size-3.5' /> 查询
        </Button>
        <Button type='button' size='sm' variant='outline' onClick={handleReset}>
          <RotateCcw className='size-3.5' /> 重置
        </Button>
      </form>

      {filterError && <p className='text-sm text-destructive'>{filterError}</p>}

      {logsQuery.isError && (
        <ErrorAlert
          error={logsQuery.error}
          onRetry={() => void logsQuery.refetch()}
        />
      )}

      {(!logsQuery.isError || logsQuery.data !== undefined) && (
        <DataGrid
          rows={rows}
          columns={columns}
          getRowId={(row) => `${row.started_at}:${row.request_id}`}
          loading={logsQuery.isPending}
          emptyText={
            <span>
              当前筛选条件下暂无推理请求日志（网关默认仅记录异常/失败请求的排障诊断日志，全部成功调用明细与计费请查看「
              <Link
                to='/usage'
                className='font-medium text-[var(--brand-text)] underline underline-offset-4'
              >
                用量与明细
              </Link>
              」）。
            </span>
          }
        />
      )}

      {logsQuery.hasNextPage && (
        <div className='flex justify-center'>
          <Button
            variant='outline'
            disabled={logsQuery.isFetchingNextPage}
            onClick={() => void logsQuery.fetchNextPage()}
          >
            {logsQuery.isFetchingNextPage ? '加载中…' : '加载更多日志'}
          </Button>
        </div>
      )}

      {selectedRequestId && (
        <RequestLogDetailSheet
          orgId={orgId}
          requestId={selectedRequestId}
          onClose={() => setSelectedRequestId(null)}
        />
      )}
    </div>
  )
}
