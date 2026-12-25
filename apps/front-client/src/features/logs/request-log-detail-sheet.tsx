import { useQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { observabilityApi } from '@/api'
import { Amount } from '@gateway/console-ui/display/amount'
import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { DetailList } from '@gateway/console-ui/display/detail-list'
import { DetailSheet } from '@gateway/console-ui/display/detail-sheet'
import { TagList } from '@gateway/console-ui/display/tag-list'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { cn } from '@gateway/console-ui/lib/utils'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { DataGrid } from '@gateway/console-ui/table'
import { Badge } from '@gateway/console-ui/ui/badge'
import { type ClientRequestLogAttempt } from '@/api/observability'
import { formatOperationLabel } from '@/lib/operations'
import { StatusBadge } from '@/components/display/status-badge'
import { httpStatusToneClass } from './log-status-tone'

const fmtCount = (value: string) => BigInt(value).toLocaleString('zh-CN')

export function RequestLogDetailSheet({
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
