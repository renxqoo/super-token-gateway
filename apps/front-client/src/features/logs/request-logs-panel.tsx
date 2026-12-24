import { useMemo, useState } from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { marketplaceApi, observabilityApi } from '@/api'
import { operations } from '@gateway/ai/values'
import { RotateCcw, Search } from 'lucide-react'
import {
  type ClientRequestLog,
  type ClientRequestLogAttempt,
  type RequestLogCursor,
} from '@/api/observability'
import { formatDateTime } from '@/lib/datetime'
import { formatOperationLabel } from '@/lib/operations'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { DetailSheet } from '@/components/display/detail-sheet'
import { StatusBadge } from '@/components/display/status-badge'
import { TagList } from '@/components/display/tag-list'
import { QueryContent } from '@/components/page/query-content'
import { DataGrid } from '@/components/resource-table'

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const fmtCount = (value: string) => BigInt(value).toLocaleString('zh-CN')

function httpStatusToneClass(status: number): string {
  if (status >= 200 && status < 300) {
    return 'border-emerald-600/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
  }
  if (status >= 400 && status < 500) {
    return 'border-amber-600/30 bg-amber-500/10 text-amber-800 dark:text-amber-300'
  }
  return 'border-red-600/30 bg-red-500/10 text-red-800 dark:text-red-300'
}

type ActiveLogFilters = {
  model?: string
  operation?: string
  status?: number
  error_code?: string
  request_id?: string
}

function RequestLogDetailSheet({
  orgId,
  requestId,
  onClose,
}: {
  orgId: string
  requestId: string
  onClose: () => void
}) {
  const detailQuery = useQuery({
    queryKey: ['client-request-log-detail', orgId, requestId],
    queryFn: () => observabilityApi.getRequestLog(orgId, requestId),
  })

  const attemptCols: ColumnDef<ClientRequestLogAttempt>[] = [
    {
      accessorKey: 'attempt',
      header: '次序',
      cell: ({ row }) => (
        <span className='font-mono text-xs'>#{row.original.attempt}</span>
      ),
    },
    {
      accessorKey: 'status',
      header: 'HTTP 状态',
      cell: ({ row }) => (
        <Badge
          variant='outline'
          className={cn('font-mono', httpStatusToneClass(row.original.status))}
        >
          {row.original.status}
        </Badge>
      ),
    },
    {
      accessorKey: 'latency_ms',
      header: '耗时 / TTFT',
      cell: ({ row }) => (
        <span className='font-mono text-xs'>
          {row.original.latency_ms} ms /{' '}
          {row.original.ttft_ms !== null ? `${row.original.ttft_ms} ms` : '—'}
        </span>
      ),
    },
    {
      accessorKey: 'retry_kind',
      header: '重试原因',
      cell: ({ row }) =>
        row.original.retry_kind ? (
          <Badge variant='secondary' className='font-mono text-xs'>
            {row.original.retry_kind}
          </Badge>
        ) : (
          <span className='text-xs text-muted-foreground'>—</span>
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
  ]

  return (
    <DetailSheet
      open
      title='请求排障详情'
      description='查看本次推理请求的故障转移尝试链、来源应用元信息、标签与结算计费拆分。'
      onClose={onClose}
    >
      <QueryContent query={detailQuery}>
        {({ request_log: log, charge }) => (
          <>
            <div className='space-y-2'>
              <h3 className='text-sm font-semibold'>请求概览</h3>
              <DetailList
                items={[
                  {
                    label: '请求 ID',
                    value: <CopyableText value={log.request_id} />,
                  },
                  { label: '开始时间', value: formatDateTime(log.started_at) },
                  {
                    label: '模型',
                    value: (
                      <span className='font-mono text-xs'>
                        {log.model_public_id}
                      </span>
                    ),
                  },
                  {
                    label: '操作类型',
                    value: formatOperationLabel(log.operation),
                  },
                  {
                    label: 'HTTP 状态',
                    value: (
                      <Badge
                        variant='outline'
                        className={cn(
                          'font-mono',
                          httpStatusToneClass(log.http_status)
                        )}
                      >
                        {log.http_status}
                      </Badge>
                    ),
                  },
                  {
                    label: '总耗时 / TTFT',
                    value: `${log.duration_ms} ms / ${log.ttft_ms !== null ? `${log.ttft_ms} ms` : '—'}`,
                  },
                  {
                    label: '响应 ID',
                    value: log.response_id ? (
                      <CopyableText value={log.response_id} />
                    ) : (
                      '—'
                    ),
                  },
                  {
                    label: '应用标题（X-Title）',
                    value: log.app_title ?? '—',
                  },
                  {
                    label: '来源地址（HTTP-Referer）',
                    value: log.app_referer ? (
                      <CopyableText value={log.app_referer} />
                    ) : (
                      '—'
                    ),
                  },
                  {
                    label: '标签',
                    value: <TagList values={log.tags} />,
                  },
                  ...(log.error_code
                    ? [
                        {
                          label: '错误码',
                          value: (
                            <code className='font-mono text-xs text-destructive'>
                              {log.error_code}
                            </code>
                          ),
                        },
                      ]
                    : []),
                  ...(log.error_message
                    ? [{ label: '错误详情', value: log.error_message }]
                    : []),
                ]}
              />
            </div>

            <div className='space-y-2'>
              <h3 className='text-sm font-semibold'>
                路由尝试链（{log.attempts.length} 次）
              </h3>
              <DataGrid
                rows={log.attempts}
                columns={attemptCols}
                getRowId={(item) => String(item.attempt)}
                emptyText='无上游尝试记录（请求在分发前被拒绝或拦截）。'
              />
            </div>

            <div className='space-y-2'>
              <h3 className='text-sm font-semibold'>结算计费明细</h3>
              {charge ? (
                <DetailList
                  items={[
                    {
                      label: '账单 ID',
                      value: <CopyableText value={charge.id} />,
                    },
                    {
                      label: '结算状态',
                      value: (
                        <StatusBadge
                          domain='chargeStatus'
                          value={charge.status}
                        />
                      ),
                    },
                    {
                      label: '客户扣费',
                      value: (
                        <Amount
                          atoms={charge.customer_cost_atoms}
                          currency={charge.customer_currency}
                          className='font-mono'
                        />
                      ),
                    },
                    {
                      label: '已退款金额',
                      value: (
                        <Amount
                          atoms={charge.refunded_atoms}
                          currency={charge.customer_currency}
                          className='font-mono'
                        />
                      ),
                    },
                    {
                      label: 'Token 统计',
                      value: `输入 ${fmtCount(charge.input_tokens)} · 输出 ${fmtCount(charge.output_tokens)} · 缓存读 ${fmtCount(charge.cache_read_tokens)} · 推理 ${fmtCount(charge.reasoning_tokens)}`,
                    },
                    ...(BigInt(charge.media_units) > 0n
                      ? [
                          {
                            label: '媒体计量单位',
                            value: fmtCount(charge.media_units),
                          },
                        ]
                      : []),
                  ]}
                />
              ) : (
                <p className='text-sm text-muted-foreground'>
                  该请求无关联结算计费记录。
                </p>
              )}
            </div>
          </>
        )}
      </QueryContent>
    </DetailSheet>
  )
}

export function RequestLogsPanel({ orgId }: { orgId: string }) {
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
    queryKey: ['client-models'],
    queryFn: () => marketplaceApi.listModels(),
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
