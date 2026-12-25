import { type CurrencyRegistry } from '@gateway/console-ui/lib/money'
import { Alert, AlertDescription } from '@gateway/console-ui/ui/alert'
import { Button } from '@gateway/console-ui/ui/button'
import { Input } from '@gateway/console-ui/ui/input'
import { Label } from '@gateway/console-ui/ui/label'
import { Switch } from '@gateway/console-ui/ui/switch'
import { type PricingSide } from '@gateway/kernel'
import { ArrowRight, Info } from 'lucide-react'
import { type PricingOperation } from '@/api/pricing'
import {
  buildCostPlusFormulaExpr,
  buildFormulaSpecFromCostPlus,
  type CostPlusFormState,
} from './pricing-formula-helpers'
import { PricingFormulaPreviewBox } from './pricing-formula-preview-box'

type Props = {
  modelId: string
  operation: PricingOperation
  side: PricingSide
  currency: string
  symbol: string
  registry: CurrencyRegistry
  state: CostPlusFormState
  onChange: (patch: Partial<CostPlusFormState>) => void
  onSwitchToFormula: (expr: string) => void
}

export function PricingCostPlusFields({
  modelId,
  operation,
  side,
  currency,
  symbol,
  registry,
  state,
  onChange,
  onSwitchToFormula,
}: Props) {
  let generatedExpr = ''
  let exprError: string | null = null
  try {
    generatedExpr = buildCostPlusFormulaExpr(state)
  } catch (err) {
    exprError = err instanceof Error ? err.message : '参数格式错误'
  }

  return (
    <div className='space-y-4'>
      {side === 'SUPPLIER' && (
        <Alert variant='destructive'>
          <AlertDescription className='text-[12px]'>
            成本加成模式依赖上游基准成本变量 supplier_cost，仅适用于「客户售价
            (CUSTOMER)」侧。请先切换定价侧别为客户售价。
          </AlertDescription>
        </Alert>
      )}

      <div className='grid min-w-0 grid-cols-1 items-start gap-6 lg:grid-cols-[1.15fr_1fr]'>
        <div className='space-y-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-4'>
          <div className='flex items-start gap-2.5 rounded-lg border border-[var(--brand-border)] bg-[var(--brand-soft)] px-3 py-2.5 text-[12px] text-[var(--brand-on-soft)]'>
            <Info className='mt-0.5 size-4 shrink-0 text-[var(--brand-primary)]' />
            <span>
              <strong>基准成本锚定：</strong>
              <code className='font-mono-tabular mx-1 rounded bg-[var(--bg-surface)]/80 px-1.5 py-0.5 text-[11px]'>
                supplier_cost
              </code>
              锚定模型基准 SUPPLIER 价卡并自动按生效汇率折算为 {currency}
              ，不因渠道折扣波动而改变客户报价；平台实际毛利仍按成交渠道折扣独立核算。
            </span>
          </div>

          <div className='grid gap-3.5 sm:grid-cols-3'>
            <div className='grid gap-1.5'>
              <Label htmlFor='pv-cp-mul' className='text-[12px]'>
                加价倍率（如 1.20 = 加成 20%）
              </Label>
              <Input
                id='pv-cp-mul'
                value={state.multiplier}
                onChange={(e) => onChange({ multiplier: e.target.value })}
                placeholder='例如 1.20'
                className='font-mono-tabular bg-[var(--bg-surface)]'
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='pv-cp-fee' className='text-[12px]'>
                单次固定附加费（{symbol}，可选）
              </Label>
              <Input
                id='pv-cp-fee'
                value={state.fixedFee}
                onChange={(e) => onChange({ fixedFee: e.target.value })}
                placeholder='例如 0.0005'
                className='font-mono-tabular bg-[var(--bg-surface)]'
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='pv-cp-min' className='text-[12px]'>
                单笔最低保底（{symbol}，可选）
              </Label>
              <Input
                id='pv-cp-min'
                value={state.minCharge}
                onChange={(e) => onChange({ minCharge: e.target.value })}
                placeholder='例如 0.001'
                className='font-mono-tabular bg-[var(--bg-surface)]'
              />
            </div>
          </div>

          <div className='flex items-center justify-between gap-4 border-t border-[var(--border-subtle)] pt-3.5'>
            <div>
              <Label
                htmlFor='pv-cp-async-cal'
                className='text-[12.5px] font-semibold text-[var(--text-primary)]'
              >
                异步任务完成按实校准（async_calibrate）
              </Label>
              <p className='mt-0.5 text-[11.5px] text-[var(--text-muted)]'>
                适用于视频生成等异步任务：任务完成后按实际产出多退少补，确保与账本守恒。
              </p>
            </div>
            <Switch
              id='pv-cp-async-cal'
              checked={state.asyncCalibrate}
              onCheckedChange={(checked) =>
                onChange({ asyncCalibrate: checked })
              }
            />
          </div>

          <div className='flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#1f2937] bg-[var(--bg-code)] px-3.5 py-2.5'>
            <div className='min-w-0 flex-1'>
              <div className='text-[11px] text-[#9ca3af]'>生成有理数公式</div>
              {exprError ? (
                <span className='text-[12px] text-[#fb7185]'>{exprError}</span>
              ) : (
                <code className='font-mono-tabular mt-0.5 block text-[12.5px] break-all text-[#e5e7eb]'>
                  {generatedExpr}
                </code>
              )}
            </div>
            <Button
              type='button'
              size='sm'
              variant='outline'
              className='shrink-0 border-white/15 bg-white/10 text-white hover:bg-white/15 hover:text-white'
              disabled={!generatedExpr}
              onClick={() => onSwitchToFormula(generatedExpr)}
            >
              在公式模式微调 <ArrowRight className='size-3.5' />
            </Button>
          </div>
        </div>

        {side === 'CUSTOMER' && !exprError && (
          <PricingFormulaPreviewBox
            modelId={modelId}
            operation={operation}
            side={side}
            currency={currency}
            registry={registry}
            buildFormulaSpec={() => buildFormulaSpecFromCostPlus(state)}
            previewKey={`cp|${modelId}|${operation}|${side}|${currency}|${generatedExpr}|${String(state.asyncCalibrate)}`}
          />
        )}
      </div>
    </div>
  )
}
