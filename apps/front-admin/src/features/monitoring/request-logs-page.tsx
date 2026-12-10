import { useState } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { type ColumnDef } from '@tanstack/react-table'
import { monitoringApi } from '@/api'
import {
  type RequestLog,
  type RequestLogAttempt,
  type RequestLogCursor,
} from '@/api/monitoring'
import { formatDateTime } from '@/lib/datetime'
import { statusOptions } from '@/lib/status'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { DetailSheet } from '@/components/display/detail-sheet'
import { ErrorAlert } from '@/components/display/error-alert'
import { StatusBadge } from '@/components/display/status-badge'
import { PageLayout } from '@/components/page/page-layout'
import {
  DataGrid,
  FilterBar,
  type FilterField,
} from '@/components/resource-table'
import { ChannelFilter, ModelFilter } from '@/features/shared/entity-filter'

const filters: FilterField[] = [
  { key: 'request_id', label: '请求 ID' },
  { key: 'model', label: '模型', control: ModelFilter },
  { key: 'channel_id', label: '命中渠道', control: ChannelFilter },
  {
    key: 'failed_channel_id',
    label: '失败尝试渠道',
    control: ChannelFilter,
  },
  {
    key: 'failure_kind',
    label: '异常分类',
    options: statusOptions('failureKind'),
  },
  {
    key: 'outcome',
    label: '结果',
    options: [
      { value: 'success', label: '成功' },
      { value: 'failed', label: '失败或取消' },
    ],
  },
]

const attemptColumns: ColumnDef<RequestLogAttempt>[] = [
  { accessorKey: 'channel', header: '渠道' },
  {
    accessorKey: 'status',
    header: '上游状态',
    cell: ({ row }) => row.original.status ?? '未收到响应',
  },
  {
    accessorKey: 'error_code',
    header: '错误码',
    cell: ({ row }) => row.original.error_code ?? '—',
  },
  {
    accessorKey: 'error_message',
    header: '错误详情',
    cell: ({ row }) => (
      <div className='min-w-36 break-words whitespace-normal'>
        {row.original.error_message ?? '—'}
      </div>
    ),
  },
]

function RequestUser({ record }: { record: RequestLog }) {
  const user = record.request_user
  if (user) {
    return (
      <span title={user.email ?? user.id}>
        {user.display_name || user.email || user.id}
      </span>
    )
  }
  if (record.api_key_id) {
    return (
      <span title={record.api_key_id}>
        API Key · {record.api_key_name ?? record.api_key_id}
      </span>
    )
  }
  return <span className='text-muted-foreground'>未识别</span>
}

function RequestLogDetails({ record }: { record: RequestLog }) {
  const billingId = record.billing_link_id ?? record.billing_request_id
  return (
    <>
      <DetailList
        items={[
          {
            label: '请求 ID',
            value: (
              <CopyableText value={record.request_id} className='max-w-none' />
            ),
          },
          { label: '请求用户', value: <RequestUser record={record} /> },
          ...(record.request_user
            ? [
                {
                  label: '用户来源',
                  value:
                    record.request_user.source === 'enterprise_member'
                      ? '企业成员 Key'
                      : '个人账户 Key',
                },
                {
                  label: '用户标识',
                  value: (
                    <CopyableText
                      value={
                        record.request_user.email ?? record.request_user.id
                      }
                    />
                  ),
                },
              ]
            : []),
          ...(record.api_key_id
            ? [
                {
                  label: 'API Key',
                  value: (
                    <CopyableText
                      value={record.api_key_id}
                      label={record.api_key_name ?? undefined}
                    />
                  ),
                },
              ]
            : []),
          { label: '开始时间', value: formatDateTime(record.started_at) },
          { label: '模型', value: record.model ?? '—' },
          { label: '操作', value: record.operation },
          { label: '渠道', value: record.channel ?? '—' },
          { label: '网关终止状态', value: record.status },
          ...(record.diagnostics
            ? [
                {
                  label: '客户端 HTTP 状态',
                  value: record.diagnostics.client_http_status ?? '未提交',
                },
                ...(record.diagnostics.terminal_error_code
                  ? [
                      {
                        label:
                          record.diagnostics.client_transport === 'sse'
                            ? 'SSE 终止错误'
                            : '客户端错误码',
                        value: record.diagnostics.terminal_error_code,
                      },
                    ]
                  : []),
              ]
            : []),
          { label: '耗时', value: `${record.duration_ms} ms` },
          ...(record.failure_kind
            ? [
                {
                  label: '异常分类',
                  value: (
                    <StatusBadge
                      domain='failureKind'
                      value={record.failure_kind}
                    />
                  ),
                },
              ]
            : []),
          ...(record.error_code &&
          record.error_code !== record.diagnostics?.terminal_error_code
            ? [{ label: '请求记录错误码', value: record.error_code }]
            : []),
          { label: '错误详情', value: record.error_message ?? '—' },
        ]}
      />
      <div className='flex flex-wrap gap-2'>
        {billingId !== record.request_id && (
          <Button variant='outline' asChild>
            <Link
              to='/requests/$requestId'
              params={{ requestId: record.request_id }}
            >
              查看请求诊断
            </Link>
          </Button>
        )}
        {billingId && (
          <Button variant='outline' asChild>
            <Link to='/requests/$requestId' params={{ requestId: billingId }}>
              查看请求账务
            </Link>
          </Button>
        )}
      </div>
      <section className='space-y-2' aria-label='渠道尝试'>
        <h3 className='font-medium'>渠道尝试</h3>
        <DataGrid
          rows={record.attempts}
          columns={attemptColumns}
          getRowId={(attempt) => attempt.id}
          emptyText='没有渠道尝试记录'
        />
      </section>
    </>
  )
}

export function RequestLogsPage() {
  const rawSearch = useSearch({ strict: false }) as Record<string, unknown>
  const navigate = useNavigate()
  const [detail, setDetail] = useState<RequestLog | null>(null)
  const str = (key: string) =>
    typeof rawSearch[key] === 'string' ? (rawSearch[key] as string) : undefined
  const request_id = str('request_id')
  const model = str('model')
  const channel = str('channel')
  const channel_id = str('channel_id')
  const failure_kind = str('failure_kind')
  const failed_channel_id = str('failed_channel_id')
  const outcome = str('outcome')
  const search = {
    request_id,
    model,
    channel,
    channel_id,
    failure_kind,
    failed_channel_id,
    outcome,
  }
  const query = useInfiniteQuery({
    queryKey: [
      'request-logs',
      request_id,
      model,
      channel,
      channel_id,
      failure_kind,
      failed_channel_id,
      outcome,
    ],
    queryFn: ({ pageParam }) =>
      monitoringApi.listRequestLogs({
        ...pageParam,
        limit: 50,
        request_id,
        model,
        channel,
        channel_id,
        failure_kind,
        failed_channel_id,
        outcome,
      }),
    initialPageParam: null as RequestLogCursor | null,
    getNextPageParam: (page) => page.next_cursor,
  })
  const columns: ColumnDef<RequestLog>[] = [
    {
      accessorKey: 'started_at',
      header: '开始时间',
      cell: ({ row }) => formatDateTime(row.original.started_at),
    },
    {
      accessorKey: 'request_id',
      header: '请求 ID',
      cell: ({ row }) => (
        <Button
          variant='link'
          className='h-auto p-0 font-mono underline underline-offset-4'
          onClick={() => setDetail(row.original)}
        >
          {row.original.request_id}
        </Button>
      ),
    },
    {
      id: 'request-user',
      header: '请求用户',
      cell: ({ row }) => <RequestUser record={row.original} />,
    },
    { accessorKey: 'model', header: '模型' },
    { accessorKey: 'operation', header: '操作' },
    { accessorKey: 'channel', header: '渠道' },
    {
      accessorKey: 'status',
      header: '网关状态',
      cell: ({ row: { original } }) => (
        <Badge
          variant={
            original.status >= 400 || original.error_code
              ? 'destructive'
              : 'secondary'
          }
        >
          {original.status}
        </Badge>
      ),
    },
    {
      accessorKey: 'error_code',
      header: '错误码',
      cell: ({ row }) => row.original.error_code ?? '—',
    },
    {
      accessorKey: 'duration_ms',
      header: '耗时',
      cell: ({ row }) => `${row.original.duration_ms} ms`,
    },
  ]

  return (
    <PageLayout
      title='请求日志'
      description='按开始时间倒序查询推理请求。点击请求 ID 查看上游状态和错误详情。'
      actions={
        <Button
          variant='outline'
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          刷新
        </Button>
      }
    >
      <FilterBar
        fields={filters}
        value={search}
        onApply={(patch) =>
          void navigate({
            to: '.',
            search: ((previous: Record<string, unknown>) => ({
              ...previous,
              ...patch,
            })) as never,
          })
        }
      />
      {query.isError && (
        <ErrorAlert error={query.error} onRetry={() => void query.refetch()} />
      )}
      <DataGrid
        rows={query.data?.pages.flatMap((page) => page.items) ?? []}
        columns={columns}
        getRowId={(record) => record.request_id}
        loading={query.isPending}
        emptyText={query.isError ? '加载失败' : '没有匹配的请求'}
      />
      {query.hasNextPage && (
        <Button
          variant='outline'
          disabled={query.isFetching}
          onClick={() => void query.fetchNextPage()}
        >
          {query.isFetchingNextPage ? '加载中…' : '加载更多'}
        </Button>
      )}
      <DetailSheet
        open={detail !== null}
        title='请求日志详情'
        onClose={() => setDetail(null)}
      >
        {detail && <RequestLogDetails record={detail} />}
      </DetailSheet>
    </PageLayout>
  )
}
