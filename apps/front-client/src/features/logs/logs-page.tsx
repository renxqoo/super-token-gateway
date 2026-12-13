import { useState } from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { billingApi } from '@/api'
import { type CustomerAsyncTask, type CustomerRequestLog } from '@/api/billing'
import { formatDateTime } from '@/lib/datetime'
import { useWorkspace } from '@/hooks/use-workspace'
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { DetailSheet } from '@/components/display/detail-sheet'
import { ErrorAlert } from '@/components/display/error-alert'
import { JsonView } from '@/components/display/json-view'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { DataGrid } from '@/components/resource-table'

function RequestChargeDetail({
  accountId,
  requestId,
}: {
  accountId: string
  requestId: string
}) {
  const chargeQuery = useQuery({
    queryKey: ['client-charge-by-req', accountId, requestId],
    queryFn: () => billingApi.getChargeByRequest(accountId, requestId),
  })
  return (
    <QueryContent query={chargeQuery}>
      {(charge) => (
        <div className='space-y-3 border-t pt-3'>
          <h4 className='text-sm font-medium'>账务计费明细</h4>
          <DetailList
            items={[
              { label: '费用 ID', value: <CopyableText value={charge.id} /> },
              { label: '结果', value: charge.outcome },
              {
                label: '客户费用',
                value: (
                  <Amount
                    atoms={charge.customer_atoms}
                    currency={charge.currency}
                  />
                ),
              },
              { label: '计费时间', value: formatDateTime(charge.created_at) },
            ]}
          />
          {charge.usage && <JsonView value={charge.usage} />}
        </div>
      )}
    </QueryContent>
  )
}

export function LogsPage() {
  const workspace = useWorkspace()
  const accountId = workspace.billingAccountId
  const [requestId, setRequestId] = useState('')
  const [model, setModel] = useState('')
  const [tag, setTag] = useState('')
  const [outcome, setOutcome] = useState('ALL')
  const [detail, setDetail] = useState<CustomerRequestLog | null>(null)

  const logsQuery = useInfiniteQuery({
    queryKey: [
      'client-request-logs',
      accountId,
      requestId,
      model,
      tag,
      outcome,
    ],
    queryFn: ({ pageParam }) =>
      billingApi.listRequestLogs(accountId!, {
        limit: 50,
        ...(requestId.trim() ? { request_id: requestId.trim() } : {}),
        ...(model.trim() ? { model: model.trim() } : {}),
        ...(tag.trim() ? { tag: tag.trim() } : {}),
        ...(outcome !== 'ALL' ? { outcome } : {}),
        ...(pageParam ?? {}),
      }),
    initialPageParam: null as {
      before_started_at: string
      before_request_id: string
    } | null,
    getNextPageParam: (page) => page.next_cursor,
    enabled: Boolean(accountId),
  })

  const tasksQuery = useQuery({
    queryKey: ['client-tasks', accountId],
    queryFn: () => billingApi.listTasks(accountId!, { limit: 50, offset: 0 }),
    enabled: Boolean(accountId),
  })

  const logCols: ColumnDef<CustomerRequestLog>[] = [
    {
      accessorKey: 'started_at',
      header: '时间',
      cell: ({ row }) => formatDateTime(row.original.started_at),
    },
    {
      accessorKey: 'request_id',
      header: '请求 ID',
      cell: ({ row }) => (
        <Button
          variant='link'
          className='h-auto p-0 font-mono text-xs'
          onClick={() => setDetail(row.original)}
        >
          {row.original.request_id.slice(0, 14)}
        </Button>
      ),
    },
    {
      accessorKey: 'model',
      header: '模型',
      cell: ({ row }) => row.original.model ?? '—',
    },
    {
      accessorKey: 'operation',
      header: '协议',
      cell: ({ row }) => row.original.operation ?? '—',
    },
    {
      accessorKey: 'status',
      header: 'HTTP 状态',
      cell: ({ row: { original } }) => (
        <Badge
          variant={
            (original.status ?? 0) >= 400 || original.error_code
              ? 'destructive'
              : 'secondary'
          }
        >
          {original.status ?? '未记录终态'}
        </Badge>
      ),
    },
    {
      accessorKey: 'duration_ms',
      header: '耗时',
      cell: ({ row }) =>
        row.original.duration_ms !== null
          ? `${row.original.duration_ms} ms`
          : '—',
    },
    {
      accessorKey: 'channel',
      header: '渠道',
      cell: ({ row }) => row.original.channel ?? '—',
    },
    {
      accessorKey: 'error_code',
      header: '错误码',
      cell: ({ row }) => row.original.error_code ?? '—',
    },
  ]

  const taskCols: ColumnDef<CustomerAsyncTask>[] = [
    {
      accessorKey: 'id',
      header: '任务 ID',
      cell: ({ row }) => <CopyableText value={row.original.id} />,
    },
    { accessorKey: 'model', header: '模型' },
    { accessorKey: 'operation', header: '操作' },
    {
      id: 'status',
      header: '状态',
      cell: ({ row }) => (
        <Badge variant='outline'>
          {row.original.status ?? row.original.state ?? 'UNKNOWN'}
        </Badge>
      ),
    },
    {
      accessorKey: 'created_at',
      header: '创建时间',
      cell: ({ row }) => formatDateTime(row.original.created_at),
    },
  ]

  const logRows = logsQuery.data?.pages.flatMap((page) => page.items) ?? []

  return (
    <PageLayout
      title='请求日志与异步任务'
      description='按时间倒序排查实时推理请求、错误原因与关联计费明细，并跟踪视频/批处理异步任务。'
    >
      <Tabs defaultValue='logs' className='gap-4'>
        <TabsList>
          <TabsTrigger value='logs'>请求日志</TabsTrigger>
          <TabsTrigger value='tasks'>异步任务</TabsTrigger>
        </TabsList>

        <TabsContent value='logs' className='space-y-4'>
          <div className='flex flex-wrap gap-3'>
            <Input
              placeholder='按请求 ID 搜索…'
              value={requestId}
              onChange={(event) => setRequestId(event.target.value)}
              className='w-64'
            />
            <Input
              placeholder='按模型筛选…'
              value={model}
              onChange={(event) => setModel(event.target.value)}
              className='w-48'
            />
            <Input
              placeholder='按标签筛选…'
              value={tag}
              onChange={(event) => setTag(event.target.value)}
              className='w-40'
            />
            <Select value={outcome} onValueChange={setOutcome}>
              <SelectTrigger className='w-36'>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value='ALL'>全部结果</SelectItem>
                <SelectItem value='success'>成功</SelectItem>
                <SelectItem value='failed'>失败</SelectItem>
              </SelectContent>
            </Select>
            <Button
              variant='outline'
              disabled={logsQuery.isFetching}
              onClick={() => void logsQuery.refetch()}
            >
              刷新
            </Button>
          </div>
          {logsQuery.isError && (
            <ErrorAlert
              error={logsQuery.error}
              onRetry={() => void logsQuery.refetch()}
            />
          )}
          <DataGrid
            rows={logRows}
            columns={logCols}
            getRowId={(row) => row.request_id}
            loading={logsQuery.isPending}
            emptyText='暂无推理请求日志'
          />
          {logsQuery.hasNextPage && (
            <Button
              variant='outline'
              disabled={logsQuery.isFetchingNextPage}
              onClick={() => void logsQuery.fetchNextPage()}
            >
              {logsQuery.isFetchingNextPage ? '加载中…' : '加载更多'}
            </Button>
          )}
        </TabsContent>

        <TabsContent value='tasks'>
          <QueryContent query={tasksQuery}>
            {({ items }) => (
              <DataGrid
                rows={items}
                columns={taskCols}
                getRowId={(row) => row.id}
                emptyText='暂无异步任务记录'
              />
            )}
          </QueryContent>
        </TabsContent>
      </Tabs>

      <DetailSheet
        open={detail !== null}
        title='请求详情与计费'
        onClose={() => setDetail(null)}
      >
        {detail && (
          <div className='space-y-4'>
            <DetailList
              items={[
                {
                  label: '请求 ID',
                  value: <CopyableText value={detail.request_id} />,
                },
                { label: '时间', value: formatDateTime(detail.started_at) },
                { label: '模型', value: detail.model ?? '—' },
                { label: '协议', value: detail.operation ?? '—' },
                { label: '渠道', value: detail.channel ?? '—' },
                { label: '上游响应 ID', value: detail.response_id ?? '—' },
                {
                  label: '标签',
                  value:
                    detail.tags && detail.tags.length > 0
                      ? detail.tags.join(', ')
                      : '—',
                },
                { label: 'HTTP 状态', value: detail.status ?? '—' },
                {
                  label: '耗时',
                  value:
                    detail.duration_ms !== null
                      ? `${detail.duration_ms} ms`
                      : '—',
                },
                { label: '错误码', value: detail.error_code ?? '—' },
                { label: '错误信息', value: detail.error_message ?? '—' },
              ]}
            />
            {accountId && detail.billing_request_id && (
              <RequestChargeDetail
                accountId={accountId}
                requestId={detail.billing_request_id}
              />
            )}
          </div>
        )}
      </DetailSheet>
    </PageLayout>
  )
}
