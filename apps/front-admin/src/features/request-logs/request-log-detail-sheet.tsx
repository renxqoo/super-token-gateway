import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { observabilityApi } from '@/api'
import { RotateCcw } from 'lucide-react'
import { type AdminUsageCharge } from '@/api/observability'
import { formatDateTime } from '@/lib/datetime'
import { useCurrencies } from '@/hooks/use-currencies'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { DetailSheet } from '@/components/display/detail-sheet'
import { JsonView } from '@/components/display/json-view'
import { StatusBadge } from '@/components/display/status-badge'
import { TagList } from '@/components/display/tag-list'
import { QueryContent } from '@/components/page/query-content'
import { ChargeRefundDialog } from './charge-refund-dialog'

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

  return (
    <>
      <DetailSheet
        open={Boolean(requestId)}
        onClose={onClose}
        title='请求诊断与计费详情'
        description={requestId ?? ''}
      >
        {requestId && (
          <QueryContent query={detailQuery}>
            {({ request_log: log, charge }) => {
              const refundableAtoms = charge
                ? BigInt(charge.customer_cost_atoms) -
                  BigInt(charge.refunded_atoms)
                : 0n
              return (
                <div className='space-y-6'>
                  <DetailList
                    items={[
                      {
                        label: 'Request ID',
                        value: <CopyableText value={log.request_id} />,
                      },
                      {
                        label: '开始时间',
                        value: formatDateTime(log.started_at, true),
                      },
                      {
                        label: '组织',
                        value: log.organization_name ? (
                          <span>
                            {log.organization_name} (
                            <CopyableText value={log.organization_id} />)
                          </span>
                        ) : (
                          <CopyableText value={log.organization_id} />
                        ),
                      },
                      {
                        label: 'API Key',
                        value: log.api_key_prefix
                          ? `${log.api_key_name ?? ''} (${log.api_key_prefix}…)`
                          : log.api_key_id
                            ? log.api_key_id
                            : '—',
                      },
                      {
                        label: '模型 / 操作',
                        value: `${log.model_public_id} (${log.operation})`,
                      },
                      {
                        label: '命中渠道',
                        value: log.channel_name ?? log.channel_id ?? '—',
                      },
                      {
                        label: 'HTTP 状态 / 延迟',
                        value: `HTTP ${log.http_status} · ${log.duration_ms}ms${log.ttft_ms !== null ? ` (TTFT ${log.ttft_ms}ms)` : ''}`,
                      },
                      {
                        label: '错误码 / 信息',
                        value: log.error_code
                          ? `${log.error_code}${log.error_message ? `：${log.error_message}` : ''}`
                          : '无错误',
                      },
                      {
                        label: 'Response ID',
                        value: <CopyableText value={log.response_id} />,
                      },
                      {
                        label: '标签',
                        value: <TagList values={log.tags} />,
                      },
                    ]}
                  />

                  <div className='space-y-2'>
                    <h3 className='text-sm font-medium'>
                      上游尝试与故障转移链（{log.attempts.length} 次）
                    </h3>
                    {log.attempts.length === 0 ? (
                      <p className='text-xs text-muted-foreground'>
                        无上游路由尝试记录。
                      </p>
                    ) : (
                      <div className='overflow-x-auto rounded-md border'>
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>#</TableHead>
                              <TableHead>上游模型 / 渠道</TableHead>
                              <TableHead>HTTP</TableHead>
                              <TableHead>延迟 / TTFT</TableHead>
                              <TableHead>重试分类 / 错误</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {log.attempts.map((attempt, index) => (
                              <TableRow
                                key={`${attempt.channel_id}-${attempt.upstream_model}-${index}`}
                              >
                                <TableCell className='font-mono text-xs'>
                                  {index + 1}
                                </TableCell>
                                <TableCell className='font-mono text-xs'>
                                  <div>{attempt.upstream_model}</div>
                                  <div className='text-[11px] text-muted-foreground'>
                                    {attempt.channel_id}
                                    {attempt.channel_key_hint
                                      ? ` · ${attempt.channel_key_hint}`
                                      : ''}
                                  </div>
                                </TableCell>
                                <TableCell>
                                  <Badge
                                    variant={
                                      attempt.status >= 400
                                        ? 'destructive'
                                        : 'secondary'
                                    }
                                    className='font-mono text-xs'
                                  >
                                    {attempt.status}
                                  </Badge>
                                </TableCell>
                                <TableCell className='font-mono text-xs tabular-nums'>
                                  {attempt.latency_ms}ms
                                  {attempt.ttft_ms !== null &&
                                  attempt.ttft_ms !== undefined
                                    ? ` / ${attempt.ttft_ms}ms`
                                    : ''}
                                </TableCell>
                                <TableCell className='font-mono text-xs text-muted-foreground'>
                                  {attempt.retry_kind ?? '—'}
                                  {attempt.error_code
                                    ? ` · ${attempt.error_code}`
                                    : ''}
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </div>
                    )}
                  </div>

                  <div className='space-y-3'>
                    <div className='flex items-center justify-between'>
                      <h3 className='text-sm font-medium'>关联计费账单</h3>
                      {charge && refundableAtoms > 0n && (
                        <Button
                          type='button'
                          size='sm'
                          variant='outline'
                          onClick={() => setRefundingCharge(charge)}
                        >
                          <RotateCcw className='size-3.5' /> 单笔退款
                        </Button>
                      )}
                    </div>
                    {charge ? (
                      <div className='space-y-4'>
                        <DetailList
                          items={[
                            {
                              label: '账单 ID',
                              value: <CopyableText value={charge.id} />,
                            },
                            {
                              label: '账单状态',
                              value: (
                                <StatusBadge
                                  domain='usageChargeStatus'
                                  value={charge.status}
                                />
                              ),
                            },
                            {
                              label: 'Token 计量',
                              value: `输入 ${charge.input_tokens} · 输出 ${charge.output_tokens} · 缓存读 ${charge.cache_read_tokens} · 思考 ${charge.reasoning_tokens}`,
                            },
                            {
                              label: '客户扣费',
                              value: (
                                <Amount
                                  atoms={charge.customer_cost_atoms}
                                  currency={charge.customer_currency}
                                  registry={registry}
                                />
                              ),
                            },
                            {
                              label: '扣款拆分（套餐/赠金/现金）',
                              value: (
                                <span className='space-x-2'>
                                  <Amount
                                    atoms={charge.sub_deducted_atoms}
                                    currency={charge.customer_currency}
                                    registry={registry}
                                  />
                                  <span>/</span>
                                  <Amount
                                    atoms={charge.grant_deducted_atoms}
                                    currency={charge.customer_currency}
                                    registry={registry}
                                  />
                                  <span>/</span>
                                  <Amount
                                    atoms={charge.cash_deducted_atoms}
                                    currency={charge.customer_currency}
                                    registry={registry}
                                  />
                                </span>
                              ),
                            },
                            {
                              label: '已退金额',
                              value: (
                                <Amount
                                  atoms={charge.refunded_atoms}
                                  currency={charge.customer_currency}
                                  registry={registry}
                                />
                              ),
                            },
                            {
                              label: '上游成本 / 补贴',
                              value: (
                                <span className='space-x-2'>
                                  <Amount
                                    atoms={charge.supplier_cost_usd_atoms}
                                    currency='USD'
                                    registry={registry}
                                  />
                                  <span>/</span>
                                  <Amount
                                    atoms={charge.subsidy_atoms}
                                    currency={charge.customer_currency}
                                    registry={registry}
                                  />
                                </span>
                              ),
                            },
                          ]}
                        />
                        {charge.pricing_snapshot && (
                          <div className='space-y-1.5'>
                            <h4 className='text-xs font-medium text-muted-foreground'>
                              定价快照（pricing_snapshot）
                            </h4>
                            <JsonView value={charge.pricing_snapshot} />
                          </div>
                        )}
                      </div>
                    ) : (
                      <p className='text-xs text-muted-foreground'>
                        该请求未产生计费账单记录。
                      </p>
                    )}
                  </div>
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
