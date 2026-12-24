import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { observabilityApi } from '@/api'
import { RotateCcw } from 'lucide-react'
import {
  type AdminUsageCharge,
  type RequestLogAttempt,
} from '@/api/observability'
import { formatDateTime } from '@/lib/datetime'
import { formatCurrencyAtoms, resolveSettlementCurrency } from '@/lib/money'
import { cn } from '@/lib/utils'
import { useCurrencies } from '@/hooks/use-currencies'
import { Button } from '@/components/ui/button'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { DetailSheet } from '@/components/display/detail-sheet'
import { JsonView } from '@/components/display/json-view'
import { ProviderBadge } from '@/components/display/provider-badge'
import { SplitBar, type SplitBarSegment } from '@/components/display/split-bar'
import { StatusBadge } from '@/components/display/status-badge'
import { TagList } from '@/components/display/tag-list'
import { QueryContent } from '@/components/page/query-content'
import { ChargeRefundDialog } from './charge-refund-dialog'

function httpStatusBadgeClass(status: number): string {
  if (status >= 500) {
    return 'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger)]'
  }
  if (status >= 400) {
    return 'border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] text-[var(--status-warning)]'
  }
  return 'border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--status-success)]'
}

type WaterfallStep = {
  attempt: RequestLogAttempt
  index: number
  startMs: number
  endMs: number
  offsetPct: number
  widthPct: number
  ttftPct: number
  streamPct: number
}

function buildWaterfallSteps(
  attempts: readonly RequestLogAttempt[],
  totalDurationMs: number
): WaterfallStep[] {
  const sumLatency = attempts.reduce(
    (sum, item) => sum + Math.max(0, item.latency_ms),
    0
  )
  const scaleMs = Math.max(totalDurationMs, sumLatency, 1)
  let cursorMs = 0

  return attempts.map((attempt, index) => {
    const startMs = cursorMs
    const duration = Math.max(0, attempt.latency_ms)
    const endMs = startMs + duration
    cursorMs = endMs

    const offsetPct = Math.min(96, (startMs / scaleMs) * 100)
    const widthPct = Math.max(
      4,
      Math.min(100 - offsetPct, (duration / scaleMs) * 100)
    )
    const hasValidTtft =
      attempt.status < 400 &&
      attempt.ttft_ms !== null &&
      attempt.ttft_ms !== undefined &&
      attempt.ttft_ms > 0 &&
      duration > 0
    const ttftRatio = hasValidTtft
      ? Math.min(1, (attempt.ttft_ms ?? 0) / duration)
      : 0

    return {
      attempt,
      index,
      startMs,
      endMs,
      offsetPct,
      widthPct,
      ttftPct: widthPct * ttftRatio,
      streamPct: widthPct * (1 - ttftRatio),
    }
  })
}

export function RequestLogDetailSheet({
  requestId,
  onClose,
}: {
  requestId: string | null
  onClose: () => void
}) {
  const { registry } = useCurrencies()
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
            {({ request_log: log, charge }) => {
              const refundableAtoms = charge
                ? BigInt(charge.customer_cost_atoms) -
                  BigInt(charge.refunded_atoms)
                : 0n
              const waterfall = buildWaterfallSteps(
                log.attempts,
                log.duration_ms
              )

              const splitSegments: SplitBarSegment[] = charge
                ? (() => {
                    const curr = resolveSettlementCurrency(
                      charge.customer_currency
                    )
                    return [
                      {
                        key: 'sub',
                        label: '套餐',
                        amount: Number(BigInt(charge.sub_deducted_atoms)),
                        displayValue: formatCurrencyAtoms(
                          charge.sub_deducted_atoms,
                          curr,
                          { registry }
                        ),
                        color: 'var(--chart-series-1)',
                      },
                      {
                        key: 'grant',
                        label: '赠金',
                        amount: Number(BigInt(charge.grant_deducted_atoms)),
                        displayValue: formatCurrencyAtoms(
                          charge.grant_deducted_atoms,
                          curr,
                          { registry }
                        ),
                        color: 'var(--chart-series-2)',
                      },
                      {
                        key: 'cash',
                        label: '现金',
                        amount: Number(BigInt(charge.cash_deducted_atoms)),
                        displayValue: formatCurrencyAtoms(
                          charge.cash_deducted_atoms,
                          curr,
                          { registry }
                        ),
                        color: 'var(--chart-series-3)',
                      },
                    ]
                  })()
                : []

              return (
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
                                  <ProviderBadge
                                    provider={log.model_public_id}
                                  />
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

                  <section className='space-y-3'>
                    <div className='flex items-center justify-between'>
                      <h3 className='text-[13.5px] font-semibold text-[var(--text-primary)]'>
                        上游尝试与故障转移链 · {log.attempts.length} 次
                      </h3>
                      <span className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
                        总耗时 {log.duration_ms.toLocaleString()}ms
                      </span>
                    </div>

                    {waterfall.length === 0 ? (
                      <div className='token-well px-4 py-3 text-[12.5px] text-[var(--text-muted)]'>
                        无上游路由尝试记录。
                      </div>
                    ) : (
                      <div className='space-y-2.5'>
                        {waterfall.map((step) => {
                          const isError = step.attempt.status >= 400
                          const isFailover =
                            isError && step.index < waterfall.length - 1
                          const streamMs =
                            step.attempt.ttft_ms !== null &&
                            step.attempt.ttft_ms !== undefined
                              ? Math.max(
                                  0,
                                  step.attempt.latency_ms - step.attempt.ttft_ms
                                )
                              : null
                          return (
                            <div
                              key={`${step.attempt.channel_id}-${step.attempt.upstream_model}-${step.index}`}
                              className={cn(
                                'rounded-xl border p-3.5',
                                isError
                                  ? 'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)]'
                                  : 'border-[var(--status-success-border)] bg-[var(--status-success-bg)]'
                              )}
                            >
                              <div className='flex items-center justify-between gap-2'>
                                <div className='flex min-w-0 items-center gap-2'>
                                  <span
                                    className={cn(
                                      'font-mono-tabular shrink-0 rounded border bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11.5px] font-bold',
                                      isError
                                        ? 'border-[var(--status-danger-border)] text-[var(--status-danger)]'
                                        : 'border-[var(--status-success-border)] text-[var(--status-success)]'
                                    )}
                                  >
                                    #{step.index + 1}
                                  </span>
                                  <ProviderBadge
                                    provider={step.attempt.upstream_model}
                                  />
                                  <span className='font-mono-tabular truncate text-[12.5px] font-semibold text-[var(--text-primary)]'>
                                    {step.attempt.upstream_model}
                                  </span>
                                  {step.attempt.channel_key_hint && (
                                    <span className='font-mono-tabular shrink-0 text-[11.5px] text-[var(--text-secondary)]'>
                                      · {step.attempt.channel_key_hint}
                                    </span>
                                  )}
                                </div>
                                <div className='flex shrink-0 items-center gap-2'>
                                  <span
                                    className={cn(
                                      'font-mono-tabular rounded-full border bg-[var(--bg-surface)] px-2 py-0.5 text-[11.5px] font-semibold whitespace-nowrap',
                                      isError
                                        ? 'border-[var(--status-danger-border)] text-[var(--status-danger)]'
                                        : 'border-[var(--status-success-border)] text-[var(--status-success)]'
                                    )}
                                  >
                                    HTTP {step.attempt.status}
                                  </span>
                                  <span
                                    className={cn(
                                      'font-mono-tabular text-[12px] font-semibold whitespace-nowrap',
                                      isError
                                        ? 'text-[var(--status-danger)]'
                                        : 'text-[var(--status-success)]'
                                    )}
                                  >
                                    {step.attempt.latency_ms.toLocaleString()}ms
                                  </span>
                                </div>
                              </div>

                              <div className='mt-2.5 flex h-2 w-full overflow-hidden rounded-full bg-[var(--bg-surface)]/80'>
                                {step.offsetPct > 0 && (
                                  <div
                                    className='h-full shrink-0'
                                    style={{ width: `${step.offsetPct}%` }}
                                  />
                                )}
                                {isError ? (
                                  <div
                                    className='h-full rounded-full'
                                    style={{
                                      width: `${step.widthPct}%`,
                                      backgroundColor: 'var(--status-danger)',
                                    }}
                                  />
                                ) : step.ttftPct > 0 ? (
                                  <>
                                    <div
                                      className='h-full rounded-l-full bg-emerald-400'
                                      style={{ width: `${step.ttftPct}%` }}
                                      title={`TTFT ${step.attempt.ttft_ms}ms`}
                                    />
                                    <div
                                      className='h-full rounded-r-full'
                                      style={{
                                        width: `${step.streamPct}%`,
                                        backgroundColor:
                                          'var(--status-success)',
                                      }}
                                      title={`Stream ${streamMs ?? 0}ms`}
                                    />
                                  </>
                                ) : (
                                  <div
                                    className='h-full rounded-full'
                                    style={{
                                      width: `${step.widthPct}%`,
                                      backgroundColor: 'var(--status-success)',
                                    }}
                                  />
                                )}
                              </div>

                              <div className='mt-2 flex flex-wrap items-center justify-between gap-2 text-[12px]'>
                                <span
                                  className={cn(
                                    'font-mono-tabular font-medium',
                                    isError
                                      ? 'text-[var(--status-danger)]'
                                      : 'text-[var(--status-success)]'
                                  )}
                                >
                                  {isError
                                    ? `${step.attempt.error_code ?? step.attempt.retry_kind ?? 'upstream_error'}${isFailover ? ' · 自动切流' : ''}`
                                    : `命中成功${step.attempt.ttft_ms != null ? ` · TTFT ${step.attempt.ttft_ms}ms + Stream ${streamMs ?? 0}ms` : ''}`}
                                </span>
                                <span className='font-mono-tabular text-[11.5px] text-[var(--text-secondary)]'>
                                  {step.startMs}ms → {step.endMs}ms
                                </span>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </section>

                  <section className='token-card space-y-4 p-4'>
                    <div className='flex items-start justify-between gap-3'>
                      <div className='min-w-0 space-y-1'>
                        <div className='flex items-center gap-2'>
                          <h3 className='text-[13.5px] font-semibold text-[var(--text-primary)]'>
                            关联计费账单
                          </h3>
                          {charge && (
                            <StatusBadge
                              domain='usageChargeStatus'
                              value={charge.status}
                              dot
                            />
                          )}
                        </div>
                        {charge && (
                          <CopyableText
                            value={charge.id}
                            className='text-[11.5px] text-[var(--text-muted)]'
                          />
                        )}
                      </div>
                      {charge && refundableAtoms > 0n && (
                        <Button
                          type='button'
                          size='sm'
                          variant='outline'
                          className='border-[var(--brand-border)] text-[var(--brand-text)] hover:bg-[var(--brand-soft)]'
                          onClick={() => setRefundingCharge(charge)}
                        >
                          <RotateCcw className='size-3.5' /> 单笔退款
                        </Button>
                      )}
                    </div>

                    {charge ? (
                      <div className='space-y-4'>
                        <div className='token-well grid grid-cols-2 gap-3 p-3 sm:grid-cols-4'>
                          <div>
                            <div className='text-[11px] font-medium text-[var(--text-muted)]'>
                              输入 Token
                            </div>
                            <div className='font-mono-tabular mt-0.5 text-[13px] font-semibold text-[var(--text-primary)]'>
                              {Number(charge.input_tokens).toLocaleString()}
                            </div>
                          </div>
                          <div>
                            <div className='text-[11px] font-medium text-[var(--text-muted)]'>
                              输出 Token
                            </div>
                            <div className='font-mono-tabular mt-0.5 text-[13px] font-semibold text-[var(--text-primary)]'>
                              {Number(charge.output_tokens).toLocaleString()}
                            </div>
                          </div>
                          <div>
                            <div className='text-[11px] font-medium text-[var(--text-muted)]'>
                              缓存命中
                            </div>
                            <div className='font-mono-tabular mt-0.5 text-[13px] font-semibold text-[var(--text-primary)]'>
                              {Number(
                                charge.cache_read_tokens
                              ).toLocaleString()}
                            </div>
                          </div>
                          <div>
                            <div className='text-[11px] font-medium text-[var(--text-muted)]'>
                              思考 Token
                            </div>
                            <div className='font-mono-tabular mt-0.5 text-[13px] font-semibold text-[var(--text-primary)]'>
                              {Number(charge.reasoning_tokens).toLocaleString()}
                            </div>
                          </div>
                        </div>

                        <div className='space-y-2'>
                          <div className='flex flex-wrap items-center justify-between gap-2 text-[12.5px]'>
                            <span className='font-medium text-[var(--text-secondary)]'>
                              扣费构成{' '}
                              <Amount
                                atoms={charge.customer_cost_atoms}
                                currency={charge.customer_currency}
                                registry={registry}
                                className='font-semibold text-[var(--text-primary)]'
                              />
                              {BigInt(charge.refunded_atoms) > 0n && (
                                <span className='ml-2 text-[11.5px] text-[var(--status-warning)]'>
                                  已退{' '}
                                  <Amount
                                    atoms={charge.refunded_atoms}
                                    currency={charge.customer_currency}
                                    registry={registry}
                                  />
                                </span>
                              )}
                            </span>
                            <span className='font-mono-tabular text-[12px] text-[var(--text-muted)]'>
                              上游成本{' '}
                              <Amount
                                atoms={charge.supplier_cost_usd_atoms}
                                currency='USD'
                                registry={registry}
                                className='font-semibold text-[var(--text-primary)]'
                              />
                              {charge.customer_currency === 'USD' &&
                                (() => {
                                  const marginAtoms =
                                    BigInt(charge.customer_cost_atoms) -
                                    BigInt(charge.refunded_atoms) -
                                    BigInt(charge.supplier_cost_usd_atoms)
                                  return (
                                    <>
                                      {' · 毛利 '}
                                      <Amount
                                        atoms={marginAtoms}
                                        currency='USD'
                                        showSign
                                        registry={registry}
                                        className={cn(
                                          'font-semibold',
                                          marginAtoms >= 0n
                                            ? 'text-[var(--status-success)]'
                                            : 'text-[var(--status-danger)]'
                                        )}
                                      />
                                    </>
                                  )
                                })()}
                              {BigInt(charge.subsidy_atoms) > 0n && (
                                <>
                                  {' · 补贴 '}
                                  <Amount
                                    atoms={charge.subsidy_atoms}
                                    currency={charge.customer_currency}
                                    registry={registry}
                                    className='font-semibold text-[var(--status-warning)]'
                                  />
                                </>
                              )}
                            </span>
                          </div>
                          <SplitBar segments={splitSegments} />
                        </div>
                      </div>
                    ) : (
                      <p className='text-[12.5px] text-[var(--text-muted)]'>
                        该请求未产生计费账单记录。
                      </p>
                    )}
                  </section>

                  {charge?.pricing_snapshot && (
                    <section className='space-y-2'>
                      <h3 className='text-[13px] font-semibold text-[var(--text-primary)]'>
                        计费快照{' '}
                        <span className='font-mono-tabular text-[12px] font-normal text-[var(--text-muted)]'>
                          pricing_snapshot
                        </span>
                      </h3>
                      <JsonView
                        title='pricing_snapshot'
                        value={charge.pricing_snapshot}
                      />
                    </section>
                  )}
                </div>
              )
            }}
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
