import { DetailList } from '@gateway/console-ui/display/detail-list'
import { DetailSheet } from '@gateway/console-ui/display/detail-sheet'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import {
  formatPerMillionRate,
  type CurrencyRegistry,
} from '@gateway/console-ui/lib/money'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import { Copy } from 'lucide-react'
import { type PriceVersionView } from '@/api/pricing'
import { operationLabel } from '@/lib/pricing'
import { StatusBadge } from '@/components/display/status-badge'

type Props = {
  version: PriceVersionView | null
  modelPublicId: string
  registry: CurrencyRegistry
  onClose: () => void
  onClone: (version: PriceVersionView) => void
}

export function PricingFormulaDetailDialog({
  version,
  modelPublicId,
  registry,
  onClose,
  onClone,
}: Props) {
  const formula = version?.pricing_spec.formula
  if (!version || !formula) return null

  return (
    <DetailSheet
      open={Boolean(version)}
      onClose={onClose}
      size='md'
      title={modelPublicId}
      description={`${operationLabel(version.operation)} · 生效时间 ${formatDateTime(version.effective_from)}`}
      badge={
        <div className='flex flex-wrap items-center gap-1.5'>
          <Badge variant='outline' className='font-mono-tabular'>
            v{version.version}
          </Badge>
          <Badge variant='brand'>
            {formula.mode === 'cost_plus' ? '成本加成公式' : '自定义公式'}
          </Badge>
          {formula.async_calibrate && <Badge variant='info'>异步校准</Badge>}
        </div>
      }
      footer={
        <>
          <Button type='button' variant='outline' onClick={onClose}>
            关闭
          </Button>
          <Button
            type='button'
            onClick={() => {
              onClose()
              onClone(version)
            }}
          >
            <Copy className='size-3.5' />{' '}
            {version.lifecycle_status === 'SCHEDULED'
              ? '修改预约'
              : '调价发布新版本'}
          </Button>
        </>
      }
    >
      <div className='rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-4'>
        <DetailList
          columns={3}
          items={[
            {
              label: '定价侧别',
              value: <StatusBadge domain='pricingSide' value={version.side} />,
            },
            {
              label: '计价币种',
              value: (
                <StatusBadge
                  domain='currency'
                  value={version.currency}
                  className='font-mono-tabular font-semibold'
                />
              ),
            },
            {
              label: '适用操作',
              value: (
                <span className='font-mono-tabular text-[12.5px]'>
                  {operationLabel(version.operation)}
                </span>
              ),
            },
          ]}
        />
      </div>

      <div className='space-y-2'>
        <p className='text-[12.5px] font-semibold text-[var(--text-primary)]'>
          公式表达式（单位：{version.currency}）
        </p>
        <div className='overflow-hidden rounded-xl border border-[#1f2937] bg-[var(--bg-code)] text-[#e5e7eb]'>
          <div className='flex items-center justify-between border-b border-white/10 px-3.5 py-2 text-[11.5px] text-[#9ca3af]'>
            <span className='font-mono-tabular'>
              formula.v11 · BigInt Rational DSL
            </span>
            <span className='font-mono-tabular text-[#34d399]'>
              ● Exact Rational
            </span>
          </div>
          <pre className='font-mono-tabular overflow-x-auto p-3.5 text-[12.5px] leading-relaxed whitespace-pre-wrap'>
            {formula.expr}
          </pre>
        </div>
      </div>

      {formula.reserve_expr && (
        <div className='space-y-2'>
          <p className='text-[12.5px] font-semibold text-[var(--text-primary)]'>
            显式预扣表达式（reserve_expr）
          </p>
          <pre className='font-mono-tabular overflow-x-auto rounded-xl border border-[#1f2937] bg-[var(--bg-code)] p-3.5 text-[12px] leading-relaxed whitespace-pre-wrap text-[#e5e7eb]'>
            {formula.reserve_expr}
          </pre>
        </div>
      )}

      {formula.custom_extractors && formula.custom_extractors.length > 0 && (
        <div className='space-y-2'>
          <p className='text-[12.5px] font-semibold text-[var(--text-primary)]'>
            自定义指标提取器（custom.*）
          </p>
          <div className='space-y-2'>
            {formula.custom_extractors.map((ext) => (
              <div
                key={ext.name}
                className='font-mono-tabular flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3 py-2 text-[12px]'
              >
                <span className='font-semibold text-[var(--text-primary)]'>
                  custom.{ext.name}
                </span>
                <Badge variant='outline' className='text-[10.5px]'>
                  {ext.source}
                </Badge>
                <span className='text-[var(--text-secondary)]'>{ext.path}</span>
                {ext.default_value && (
                  <span className='text-[var(--text-muted)]'>
                    默认={ext.default_value}
                  </span>
                )}
                {ext.ceiling && (
                  <span className='text-[var(--text-muted)]'>
                    上限={ext.ceiling}
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {formula.display_summary && (
        <div className='space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-4'>
          <p className='text-[12.5px] font-semibold text-[var(--text-primary)]'>
            目录展示摘要
          </p>
          <div className='font-mono-tabular flex flex-wrap gap-3 text-[12px] text-[var(--text-secondary)]'>
            {formula.display_summary.prompt && (
              <span>
                输入：
                {formatPerMillionRate(
                  formula.display_summary.prompt,
                  version.currency,
                  registry
                )}
              </span>
            )}
            {formula.display_summary.completion && (
              <span>
                输出：
                {formatPerMillionRate(
                  formula.display_summary.completion,
                  version.currency,
                  registry
                )}
              </span>
            )}
            {formula.display_summary.unit_label && (
              <span>单位：{formula.display_summary.unit_label}</span>
            )}
          </div>
        </div>
      )}
    </DetailSheet>
  )
}
