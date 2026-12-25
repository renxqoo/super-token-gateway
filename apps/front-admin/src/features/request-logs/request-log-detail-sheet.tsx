import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { observabilityApi } from '@/api'
import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { DetailList } from '@gateway/console-ui/display/detail-list'
import { DetailSheet } from '@gateway/console-ui/display/detail-sheet'
import { TagList } from '@gateway/console-ui/display/tag-list'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { cn } from '@gateway/console-ui/lib/utils'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { type AdminUsageCharge } from '@/api/observability'
import { ProviderBadge } from '@/components/display/provider-badge'
import { ChargeRefundDialog } from './charge-refund-dialog'
import { RequestLogAttemptTimeline } from './request-log-attempt-timeline'
import { RequestLogChargeSection } from './request-log-charge-section'

function httpStatusBadgeClass(status: number): string {
  if (status >= 500) {
    return 'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger)]'
  }
  if (status >= 400) {
    return 'border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] text-[var(--status-warning)]'
  }
  return 'border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--status-success)]'
}

export function RequestLogDetailSheet({
  requestId,
  onClose,
}: {
  requestId: string | null
  onClose: () => void
}) {
  const [refundingCharge, setRefundingCharge] =
    useState<AdminUsageCharge | null>(null)

  const detailQuery = useQuery({
    queryKey: ['admin-request-log-detail', requestId],
    queryFn: () => observabilityApi.getRequestLog(requestId!),
    enabled: Boolean(requestId),
  })

  const loadedLog = detailQuery.data?.request_log

  return (
    <>
      <DetailSheet
        open={Boolean(requestId)}
        onClose={onClose}
        size='lg'
        title='请求诊断与计费详情'
        copyableId={requestId ?? undefined}
        badge={
          loadedLog ? (
            <span
              className={cn(
                'font-mono-tabular inline-flex items-center rounded-full border px-2 py-0.5 text-[11.5px] font-semibold whitespace-nowrap',
                httpStatusBadgeClass(loadedLog.http_status)
              )}
            >
              HTTP {loadedLog.http_status}
            </span>
          ) : undefined
        }
        description={
          loadedLog
            ? `${loadedLog.model_public_id} · ${loadedLog.operation}`
            : '查看请求链路诊断与关联计费快照'
        }
      >
        {requestId && (
          <QueryContent query={detailQuery}>
            {({ request_log: log, charge }) => (
              <div className='space-y-6'>
                <section className='token-well p-4'>
                  <DetailList
                    columns={2}
                    items={[
                      {
                        label: '开始时间',
                        value: (
                          <span className='font-mono-tabular text-[12.5px]'>
                            {formatDateTime(log.started_at, true)}
                          </span>
                        ),
                      },
                      {
                        label: '所属组织',
                        value: log.organization_name ? (
                          <div className='flex flex-wrap items-center gap-1.5'>
                            <span className='font-semibold'>
                              {log.organization_name}
                            </span>
                            <CopyableText
                              value={log.organization_id}
                              className='max-w-28 text-[11.5px] text-[var(--text-muted)]'
                            />
                          </div>
                        ) : (
                          <CopyableText value={log.organization_id} />
                        ),
                      },
                      {
                        label: 'API Key',
                        value: (
                          <span className='font-mono-tabular text-[12.5px]'>
                            {log.api_key_prefix
                              ? `${log.api_key_name ?? ''} (${log.api_key_prefix}…)`
                              : (log.api_key_id ?? '—')}
                          </span>
                        ),
                      },
                      {
                        label: '请求模型',
                        value: (
                          <div className='font-mono-tabular flex items-center gap-1.5 text-[12.5px] font-semibold'>
                            {log.model_public_id &&
                              log.model_public_id !== 'unknown' && (
                                <ProviderBadge provider={log.model_public_id} />
                              )}
                            <span>{log.model_public_id}</span>
                          </div>
                        ),
                      },
                      {
                        label: '最终命中渠道',
                        value: (
                          <div className='flex items-center gap-1.5 text-[12.5px]'>
                            {log.channel_name && (
                              <ProviderBadge provider={log.channel_name} />
                            )}
                            <span>
                              {log.channel_name ?? log.channel_id ?? '—'}
                            </span>
                          </div>
                        ),
                      },
                      {
                        label: '总延迟 / TTFT',
                        value: (
                          <span className='font-mono-tabular text-[12.5px] font-semibold'>
                            {log.duration_ms.toLocaleString()}ms
                            {log.ttft_ms !== null
                              ? ` / ${log.ttft_ms.toLocaleString()}ms`
                              : ''}
                          </span>
                        ),
                      },
                      {
                        label: '操作 / Response ID',
                        value: (
                          <div className='space-y-0.5'>
                            <div className='font-mono-tabular text-[12px] text-[var(--text-secondary)]'>
                              {log.operation}
                            </div>
                            {log.response_id && (
                              <CopyableText
                                value={log.response_id}
                                className='max-w-48 text-[11.5px]'
                              />
                            )}
                          </div>
                        ),
                      },
                      {
                        label: '错误 / 标签',
                        value: (
                          <div className='space-y-1'>
                            <div
                              className={cn(
                                'text-[12px]',
                                log.error_code
                                  ? 'font-mono-tabular text-[var(--status-danger)]'
                                  : 'text-[var(--text-muted)]'
                              )}
                            >
                              {log.error_code
                                ? `${log.error_code}${log.error_message ? `：${log.error_message}` : ''}`
                                : '无错误'}
                            </div>
                            {log.tags.length > 0 && (
                              <TagList values={log.tags} />
                            )}
                          </div>
                        ),
                      },
                    ]}
                  />
                </section>

                <RequestLogAttemptTimeline
                  attempts={log.attempts}
                  totalDurationMs={log.duration_ms}
                />

                <RequestLogChargeSection
                  charge={charge}
                  onRefund={setRefundingCharge}
                />
              </div>
            )}
          </QueryContent>
        )}
      </DetailSheet>

      {refundingCharge && (
        <ChargeRefundDialog
          key={refundingCharge.id}
          charge={refundingCharge}
          onClose={() => setRefundingCharge(null)}
        />
      )}
    </>
  )
}
