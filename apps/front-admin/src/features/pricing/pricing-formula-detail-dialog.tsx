import { Copy } from 'lucide-react'
import { type PriceVersionView } from '@/api/pricing'
import { formatDateTime } from '@/lib/datetime'
import { formatPerMillionRate, type CurrencyRegistry } from '@/lib/money'
import { operationLabel } from '@/lib/pricing'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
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
    <Dialog open={Boolean(version)} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='max-h-[85vh] overflow-y-auto sm:max-w-2xl'>
        <DialogHeader>
          <DialogTitle className='flex flex-wrap items-center gap-2'>
            <span className='font-mono text-sm'>{modelPublicId}</span>
            <Badge variant='outline' className='font-mono text-xs'>
              v{version.version}
            </Badge>
            <Badge variant='secondary' className='text-xs'>
              {formula.mode === 'cost_plus' ? '成本加成公式' : '自定义公式'}
            </Badge>
          </DialogTitle>
          <DialogDescription>
            {operationLabel(version.operation)} · 生效时间{' '}
            {formatDateTime(version.effective_from)}
          </DialogDescription>
        </DialogHeader>

        <div className='space-y-4'>
          <div className='flex flex-wrap items-center gap-1.5'>
            <StatusBadge domain='pricingSide' value={version.side} />
            <StatusBadge domain='currency' value={version.currency} />
            {formula.async_calibrate && (
              <Badge variant='outline' className='text-xs'>
                异步完成按实校准
              </Badge>
            )}
          </div>

          <div className='space-y-1.5'>
            <p className='text-xs font-semibold'>
              公式表达式（单位：{version.currency}）
            </p>
            <pre className='overflow-x-auto rounded-md border bg-muted/40 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap'>
              {formula.expr}
            </pre>
          </div>

          {formula.reserve_expr && (
            <div className='space-y-1.5'>
              <p className='text-xs font-semibold'>
                显式预扣表达式（reserve_expr）
              </p>
              <pre className='overflow-x-auto rounded-md border bg-muted/40 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap'>
                {formula.reserve_expr}
              </pre>
            </div>
          )}

          {formula.custom_extractors &&
            formula.custom_extractors.length > 0 && (
              <div className='space-y-1.5'>
                <p className='text-xs font-semibold'>
                  自定义指标提取器（custom.*）
                </p>
                <div className='space-y-1.5'>
                  {formula.custom_extractors.map((ext) => (
                    <div
                      key={ext.name}
                      className='flex flex-wrap items-center gap-2 rounded border bg-muted/20 px-2.5 py-1.5 font-mono text-xs'
                    >
                      <span className='font-semibold'>custom.{ext.name}</span>
                      <Badge variant='outline' className='text-[10px]'>
                        {ext.source}
                      </Badge>
                      <span className='text-muted-foreground'>{ext.path}</span>
                      {ext.default_value && (
                        <span className='text-muted-foreground'>
                          默认={ext.default_value}
                        </span>
                      )}
                      {ext.ceiling && (
                        <span className='text-muted-foreground'>
                          上限={ext.ceiling}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

          {formula.display_summary && (
            <div className='space-y-1'>
              <p className='text-xs font-semibold'>目录展示摘要</p>
              <div className='flex flex-wrap gap-3 font-mono text-xs text-muted-foreground'>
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
        </div>

        <DialogFooter>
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
            <Copy className='size-3.5' /> 复制新建版本
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
