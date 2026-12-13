import { type Charge, type ChargeSettlementBasis } from '@/api/finance'
import { summarizePromptCache } from '@/lib/usage-metrics'
import { Badge } from '@/components/ui/badge'
import { DetailList } from '@/components/display/detail-list'
import { JsonView } from '@/components/display/json-view'

const basisLabels: Record<ChargeSettlementBasis['customer'], string> = {
  observed: '上游或协议计量',
  estimated: '含估算用量',
  observed_partial: '按已观察用量',
  request_completion: '按次',
  input_characters: '按字符',
  receipt: '对账回执',
  manual: '人工确认',
  unrecorded: '未记录',
}

export function ChargeBasis({ basis }: { basis: Charge['settlement_basis'] }) {
  const customer = basis?.customer ?? 'unrecorded'
  const supplier = basis?.supplier ?? 'unrecorded'
  const estimated = customer === 'estimated' || supplier === 'estimated'
  const dimensions = basis?.estimated_dimensions
    ?.map((dimension) =>
      dimension === 'input_tokens' ? '输入 Token' : '输出 Token'
    )
    .join('、')

  return (
    <div className='space-y-1'>
      {customer === supplier ? (
        <Badge variant={estimated ? 'secondary' : 'outline'}>
          {basisLabels[customer]}
        </Badge>
      ) : (
        <div className='flex flex-wrap gap-x-3 gap-y-1'>
          <span>客户费用 · {basisLabels[customer]}</span>
          <span>上游成本 · {basisLabels[supplier]}</span>
        </div>
      )}
      {estimated && (
        <div className='text-xs text-muted-foreground'>
          {dimensions ? `估算维度 · ${dimensions}` : '估算维度未记录'}
        </div>
      )}
    </div>
  )
}

function tokenCount(raw: unknown): bigint | null {
  if (typeof raw === 'number')
    return Number.isSafeInteger(raw) && raw >= 0 ? BigInt(raw) : null
  return typeof raw === 'string' && /^[0-9]+$/.test(raw) ? BigInt(raw) : null
}

function cacheReadRatio(usage: Charge['usage']) {
  if (!usage) return null
  const input = tokenCount(usage.input_tokens)
  const hit = tokenCount(usage.cached_input_tokens)
  if (input === null || hit === null) return null
  const {
    cache_write_tokens: aggregate,
    cache_write_5m_tokens: short,
    cache_write_1h_tokens: long,
  } = usage
  let writes = 0n
  if (aggregate !== undefined) {
    const count = tokenCount(aggregate)
    if (count === null) return null
    writes = count
  } else if (short !== undefined || long !== undefined) {
    const shortCount = tokenCount(short)
    const longCount = tokenCount(long)
    if (shortCount === null || longCount === null) return null
    writes = shortCount + longCount
  }
  const { totalInputTokens, cacheHitRate } = summarizePromptCache(
    input,
    hit,
    writes
  )
  if (cacheHitRate === null) return null
  const percent = hit > 0n && cacheHitRate === 0 ? '<0.1%' : `${cacheHitRate}%`
  return { percent, hit, total: totalInputTokens }
}

export function ChargeUsageDetails({ charge }: { charge: Charge }) {
  const ratio = cacheReadRatio(charge.usage)
  const basis = charge.settlement_basis
  const approximate =
    basis?.estimated_dimensions?.includes('input_tokens') ||
    (basis?.estimated_dimensions === null &&
      (basis.customer === 'estimated' || basis.supplier === 'estimated'))
  return (
    <div className='space-y-2'>
      <h3 className='font-medium'>用量</h3>
      <DetailList
        items={[
          {
            label: '输入缓存命中率',
            value: ratio ? (
              <span className='tabular-nums'>
                {approximate ? '约 ' : ''}
                {ratio.percent}
                <span className='ms-2 text-xs text-muted-foreground'>
                  （{ratio.hit.toLocaleString()} /{' '}
                  {ratio.total.toLocaleString()} Token）
                </span>
              </span>
            ) : (
              '—'
            ),
          },
        ]}
      />
      <JsonView value={charge.usage} />
    </div>
  )
}
