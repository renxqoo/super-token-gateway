import { Amount } from '@gateway/console-ui/display/amount'
import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { DetailList } from '@gateway/console-ui/display/detail-list'
import { DetailSheet } from '@gateway/console-ui/display/detail-sheet'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { type UsageCharge } from '@/api/billing'
import { formatOperationLabel } from '@/lib/operations'
import { StatusBadge } from '@/components/display/status-badge'
import { formatUsageCount } from './usage-aggregations'

export function UsageChargeDetailSheet({
  charge,
  modelNameById,
  keyNameById,
  onClose,
}: {
  charge: UsageCharge
  modelNameById: ReadonlyMap<string, string>
  keyNameById: ReadonlyMap<string, string>
  onClose: () => void
}) {
  return (
    <DetailSheet open title='推理计费详情' onClose={onClose}>
      <DetailList
        items={[
          {
            label: '请求 ID',
            value: <CopyableText value={charge.request_id} />,
          },
          {
            label: '时间',
            value: formatDateTime(charge.created_at),
          },
          {
            label: '模型',
            value: modelNameById.get(charge.model_id) ?? charge.model_id,
          },
          {
            label: 'API Key',
            value: charge.api_key_id
              ? (keyNameById.get(charge.api_key_id) ?? charge.api_key_id)
              : '—',
          },
          {
            label: '操作',
            value: formatOperationLabel(charge.operation),
          },
          {
            label: '状态',
            value: <StatusBadge domain='chargeStatus' value={charge.status} />,
          },
          {
            label: '总计费',
            value: (
              <Amount
                atoms={charge.customer_cost_atoms}
                currency={charge.customer_currency}
              />
            ),
          },
          {
            label: '扣款拆分（订阅 / 赠金 / 现金）',
            value: (
              <span className='font-mono text-xs'>
                <Amount
                  atoms={charge.sub_deducted_atoms}
                  currency={charge.customer_currency}
                />{' '}
                /{' '}
                <Amount
                  atoms={charge.grant_deducted_atoms}
                  currency={charge.customer_currency}
                />{' '}
                /{' '}
                <Amount
                  atoms={charge.cash_deducted_atoms}
                  currency={charge.customer_currency}
                />
              </span>
            ),
          },
          {
            label: '已退款',
            value: (
              <Amount
                atoms={charge.refunded_atoms}
                currency={charge.customer_currency}
              />
            ),
          },
          {
            label: 'Token 统计',
            value: `输入 ${formatUsageCount(charge.input_tokens)} · 输出 ${formatUsageCount(charge.output_tokens)} · 缓存读 ${formatUsageCount(charge.cache_read_tokens)} · 推理 ${formatUsageCount(charge.reasoning_tokens)}`,
          },
          {
            label: '延迟 / 首字耗时',
            value: `${charge.latency_ms} ms / ${charge.ttft_ms !== null ? `${charge.ttft_ms} ms` : '—'}`,
          },
          ...(charge.error_code
            ? [{ label: '错误码', value: charge.error_code }]
            : []),
        ]}
      />
    </DetailSheet>
  )
}
