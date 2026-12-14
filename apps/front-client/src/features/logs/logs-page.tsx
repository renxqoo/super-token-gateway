import { useState } from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { billingApi } from '@/api'
import {
  type CustomerAsyncTask,
  type CustomerRequestLog,
  type BillingExplanation,
} from '@/api/billing'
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

function billingStatus(billing: BillingExplanation) {
  if (billing.delivery === 'review' && billing.hold_state === 'SETTLED')
    return '扣款复核中'
  if (billing.hold_state === 'UNKNOWN') return '费用待核'
  if (billing.hold_state === 'HELD') return '已预扣'
  if (billing.hold_state === 'RELEASED') return '已释放'
  if (billing.hold_state === 'SETTLED')
    return billing.refunded_atoms !== '0' ? '已退款' : '已结算'
  return '待复核'
}

function AdmissionSummary({ log }: { log: CustomerRequestLog }) {
  const budget = log.budget_rejection
  if (!budget || log.status !== 402) return null
  const keyLimited = log.error_code === 'key_spend_limit_exceeded'
  return (
    <div className='space-y-3 border-t pt-3'>
      <h4 className='text-sm font-medium'>
        {keyLimited
          ? 'API Key 限额不足'
          : log.error_code === 'member_allocation_insufficient'
            ? '成员额度不足'
            : '可用余额不足'}
      </h4>
      <p className='text-sm text-muted-foreground'>
        本次请求未新增预扣。
        {keyLimited && '请检查此 Key 的消费限额和重置时间。'}
        请求上限为 {budget.requested_output_tokens} 个输出 Token，当前最多可支持{' '}
        {budget.affordable_output_tokens} 个，最低要求为{' '}
        {budget.minimum_output_tokens} 个。
      </p>
      <DetailList
        items={[
          {
            label: '请求预扣',
            value: (
              <Amount
                atoms={budget.requested_atoms}
                currency={budget.currency}
              />
            ),
          },
          {
            label: '最低预扣',
            value: (
              <Amount atoms={budget.minimum_atoms} currency={budget.currency} />
            ),
          },
          {
            label: '请求时可用',
            value: (
              <Amount
                atoms={budget.available_atoms}
                currency={budget.currency}
              />
            ),
          },
        ]}
      />
    </div>
  )
}

function BillingSummary({ billing }: { billing: BillingExplanation }) {
  const amount = (atoms: string | null) =>
    atoms === null ? (
      '尚未确定'
    ) : (
      <Amount atoms={atoms} currency={billing.currency} />
    )
  return (
    <div className='space-y-3 border-t pt-3'>
      <h4 className='text-sm font-medium'>{billingStatus(billing)}</h4>
      {billing.hold_state === 'UNKNOWN' && (
        <p className='text-sm text-muted-foreground'>
          {billing.reason === 'usage_missing'
            ? '尚未收到用量。'
            : billing.reason === 'usage_incomplete'
              ? '计费用量不完整。'
              : '费用正在核对。'}
          预扣已计入余额，无需重复提交。
        </p>
      )}
      <DetailList
        items={[
          {
            label: '交付状态',
            value: billing.review_decision
              ? '已复核'
              : billing.delivery
                ? {
                    pending: '等待写出确认',
                    completed: '网关已写出',
                    review: '复核中',
                    failed: '写出失败',
                    unconfirmed: '未确认',
                  }[billing.delivery]
                : '未记录',
          },
          { label: '仍冻结', value: amount(billing.reserved_atoms) },
          { label: '原实扣', value: amount(billing.charged_atoms) },
          { label: '已释放', value: amount(billing.released_atoms) },
          { label: '已退', value: amount(billing.refunded_atoms) },
          { label: '净收', value: amount(billing.net_atoms) },
          ...(billing.hold_state === 'UNKNOWN'
            ? [
                {
                  label: '核费截止时间',
                  value: billing.customer_deadline_at
                    ? formatDateTime(billing.customer_deadline_at)
                    : '未设定',
                },
              ]
            : []),
        ]}
      />
    </div>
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
      id: 'billing',
      header: '计费状态',
      cell: ({ row }) =>
        row.original.billing_explanation
          ? billingStatus(row.original.billing_explanation)
          : row.original.budget_rejection
            ? '预扣未通过'
            : '—',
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
            <AdmissionSummary log={detail} />
            {detail.billing_explanation && (
              <BillingSummary billing={detail.billing_explanation} />
            )}
            {accountId &&
              detail.billing_request_id &&
              (!detail.billing_explanation ||
                detail.billing_explanation.hold_state === 'SETTLED') && (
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
