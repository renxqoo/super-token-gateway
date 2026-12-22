import { type PricingSide } from '@gateway/kernel'
import { ArrowRight, Info } from 'lucide-react'
import { type PricingOperation } from '@/api/pricing'
import { type CurrencyRegistry } from '@/lib/money'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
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
          <AlertDescription className='text-xs'>
            成本加成模式依赖上游基准成本变量 supplier_cost，仅适用于「客户售价
            (CUSTOMER)」侧。请先切换定价侧别为客户售价。
          </AlertDescription>
        </Alert>
      )}

      <div className='space-y-3 rounded-md border p-3'>
        <div className='flex items-start gap-2 rounded bg-muted/40 p-2.5 text-xs text-muted-foreground'>
          <Info className='mt-0.5 size-4 shrink-0 text-primary' />
          <span>
            <strong className='text-foreground'>基准成本锚定：</strong>
            <code className='mx-1 rounded bg-muted px-1 py-0.5 font-mono text-[11px]'>
              supplier_cost
            </code>
            锚定模型基准 SUPPLIER 价卡并自动按生效汇率折算为 {currency}
            ，不因渠道折扣波动而改变客户报价；平台实际毛利仍按成交渠道折扣独立核算。
          </span>
        </div>

        <div className='grid gap-3 sm:grid-cols-3'>
          <div className='grid gap-1'>
            <Label htmlFor='pv-cp-mul'>加价倍率（如 1.20 = 加成 20%）</Label>
            <Input
              id='pv-cp-mul'
              value={state.multiplier}
              onChange={(e) => onChange({ multiplier: e.target.value })}
              placeholder='例如 1.20'
            />
          </div>
          <div className='grid gap-1'>
            <Label htmlFor='pv-cp-fee'>单次固定附加费（{symbol}，可选）</Label>
            <Input
              id='pv-cp-fee'
              value={state.fixedFee}
              onChange={(e) => onChange({ fixedFee: e.target.value })}
              placeholder='例如 0.0005'
            />
          </div>
          <div className='grid gap-1'>
            <Label htmlFor='pv-cp-min'>单笔最低保底（{symbol}，可选）</Label>
            <Input
              id='pv-cp-min'
              value={state.minCharge}
              onChange={(e) => onChange({ minCharge: e.target.value })}
              placeholder='例如 0.001'
            />
          </div>
        </div>

        <div className='flex items-center justify-between border-t pt-3'>
          <div>
            <Label htmlFor='pv-cp-async-cal' className='text-xs font-medium'>
              异步任务完成按实校准（async_calibrate）
            </Label>
            <p className='text-[11px] text-muted-foreground'>
              适用于视频生成等异步任务：任务完成后按实际产出多退少补，确保与账本守恒。
            </p>
          </div>
          <Switch
            id='pv-cp-async-cal'
            checked={state.asyncCalibrate}
            onCheckedChange={(checked) => onChange({ asyncCalibrate: checked })}
          />
        </div>

        <div className='flex flex-wrap items-center justify-between gap-2 rounded border bg-muted/30 px-3 py-2'>
          <div className='min-w-0 flex-1'>
            <span className='text-[11px] text-muted-foreground'>
              生成公式：
            </span>
            {exprError ? (
              <span className='ml-1 text-xs text-destructive'>{exprError}</span>
            ) : (
              <code className='ml-1 font-mono text-xs break-all'>
                {generatedExpr}
              </code>
            )}
          </div>
          <Button
            type='button'
            size='sm'
            variant='outline'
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
  )
}
