import { cn } from '@gateway/console-ui/lib/utils'
import { Alert, AlertDescription } from '@gateway/console-ui/ui/alert'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@gateway/console-ui/ui/dialog'
import { Input } from '@gateway/console-ui/ui/input'
import { Label } from '@gateway/console-ui/ui/label'
import { Code2 } from 'lucide-react'
import { type AdminModel } from '@/api/catalog'
import { type PriceVersionView } from '@/api/pricing'
import { PricingCostPlusFields } from './pricing-cost-plus-fields'
import { PricingFormulaEditor } from './pricing-formula-editor'
import { type PricingEditorMode } from './pricing-formula-helpers'
import { PricingNegativeMarginAlert } from './pricing-negative-margin-alert'
import { PricingSimpleMarginPreview } from './pricing-simple-margin-preview'
import { type PriceVersionDialogMode } from './pricing-version-dialog-meta'
import {
  PricingVersionImageFields,
  PricingVersionMediaFields,
} from './pricing-version-media-fields'
import { PricingVersionScopeHeader } from './pricing-version-scope-header'
import { PricingVersionTextFields } from './pricing-version-text-fields'
import { usePricingVersionForm } from './use-pricing-version-form'

const MODE_HINTS: Record<PricingEditorMode, string> = {
  simple: '可视化录入线性费率、阶梯跳档与多模态属性矩阵',
  cost_plus: '自动锚定基准上游成本并按精确倍率与保底价加成',
  formula: '支持条件分支、自定义指标抽取、显式预扣与异步校准',
}

const EDITOR_TABS = [
  { id: 'simple', label: '简单模式' },
  { id: 'cost_plus', label: '成本加成' },
  { id: 'formula', label: '公式模式' },
] as const

export function PricingVersionDialog({
  open,
  onClose,
  models,
  initialVersion,
  existingVersions,
  mode = initialVersion ? 'adjust' : 'create',
}: {
  open: boolean
  onClose: () => void
  models: readonly AdminModel[]
  initialVersion?: PriceVersionView | null
  existingVersions?: readonly PriceVersionView[]
  mode?: PriceVersionDialogMode
}) {
  const form = usePricingVersionForm({
    models,
    initialVersion,
    existingVersions,
    mode,
    onClose,
  })

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='flex max-h-[92vh] flex-col gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-[1140px]'>
        <DialogHeader className='shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-7 py-4'>
          <div className='flex flex-wrap items-center gap-3'>
            <DialogTitle className='pe-0 text-[16px]'>
              {form.modeCopy.title}
            </DialogTitle>
            <Badge
              variant='brand'
              className='font-mono-tabular text-[11.5px] font-semibold'
            >
              BigInt Exact Rational
            </Badge>
          </div>
          <DialogDescription>
            支持简单定价、成本加成与精确有理数公式三种模式，支持小数或分数（如
            1/3）及保存前护栏沙箱试算。
          </DialogDescription>
        </DialogHeader>

        <form
          onSubmit={form.handleSubmit}
          className='flex min-h-0 flex-1 flex-col overflow-hidden'
        >
          <div className='min-w-0 flex-1 space-y-5 overflow-y-auto px-7 py-5'>
            {form.negativeMargin && (
              <PricingNegativeMarginAlert
                details={form.negativeMargin}
                confirmed={form.confirmNegativeMargin}
                registry={form.registry}
                onConfirmedChange={form.setConfirmNegativeMargin}
              />
            )}

            {form.error && !form.negativeMargin && (
              <Alert variant='destructive'>
                <AlertDescription>{form.error}</AlertDescription>
              </Alert>
            )}

            <PricingVersionScopeHeader
              mode={mode}
              initialVersion={initialVersion}
              scopeLocked={form.scopeLocked}
              models={models}
              modelId={form.modelId}
              operation={form.operation}
              side={form.side}
              currency={form.currency}
              availableCurrencies={form.availableCurrencies}
              activeCurrencyMeta={form.activeCurrencyMeta}
              modelActiveVersions={form.modelActiveVersions}
              registry={form.registry}
              onModelChange={form.handleModelChange}
              onOperationChange={form.handleOperationChange}
              onSideChange={form.handleSideChange}
              onCurrencyChange={form.handleCurrencyChange}
            />

            <div className='flex flex-wrap items-center justify-between gap-3'>
              <div
                className='inline-flex rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-1'
                role='tablist'
                aria-label='定价录入模式'
              >
                {EDITOR_TABS.map((tab) => {
                  const disabled =
                    tab.id === 'cost_plus' && form.side === 'SUPPLIER'
                  const active = form.editorMode === tab.id
                  return (
                    <button
                      key={tab.id}
                      type='button'
                      role='tab'
                      aria-selected={active}
                      disabled={disabled}
                      title={
                        disabled
                          ? '成本加成依赖上游基准成本，仅适用于客户售价侧'
                          : undefined
                      }
                      onClick={() => form.handleEditorModeTabClick(tab.id)}
                      className={cn(
                        'rounded-lg px-4 py-1.5 text-[13px] whitespace-nowrap transition-colors disabled:pointer-events-none disabled:opacity-45',
                        active
                          ? 'bg-[var(--brand-primary)] font-semibold text-[var(--text-on-brand)] shadow-xs'
                          : 'font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      )}
                    >
                      {tab.label}
                    </button>
                  )
                })}
              </div>

              <div className='flex items-center gap-3'>
                <span className='hidden text-[12px] text-[var(--text-muted)] md:inline'>
                  {MODE_HINTS[form.editorMode]}
                </span>
                {form.editorMode === 'simple' && (
                  <Button
                    type='button'
                    size='sm'
                    variant='outline'
                    className='h-8 gap-1.5 text-[12px]'
                    onClick={form.handleConvertSimpleToFormula}
                  >
                    <Code2 className='size-3.5' /> 转为公式
                  </Button>
                )}
              </div>
            </div>

            {form.editorMode === 'simple' && form.modality === 'text' && (
              <PricingVersionTextFields
                operation={form.operation}
                currency={form.currency}
                symbol={form.symbol}
                {...form.textFields}
                advancedOpen={form.advancedOpen}
                cliffEnabled={form.cliffEnabled}
                cliffRows={form.cliffRows}
                extraRates={form.extraRates}
                onChangeField={form.handleChangeTextField}
                onAdvancedOpenChange={form.setAdvancedOpen}
                onCliffEnabledChange={form.handleCliffEnabledChange}
                onUpdateCliffRow={form.handleUpdateCliffRow}
                onAddCliffRow={form.handleAddCliffRow}
                onRemoveCliffRow={form.handleRemoveCliffRow}
                onAddExtraRate={form.handleAddExtraRate}
                onUpdateExtraRate={form.handleUpdateExtraRate}
                onRemoveExtraRate={form.handleRemoveExtraRate}
              />
            )}

            {form.editorMode === 'simple' && form.modality === 'image' && (
              <PricingVersionImageFields
                symbol={form.symbol}
                imageBillingMode={form.imageState.billingMode}
                imageBaseRate={form.imageState.baseRate}
                imageInputTokenRate={form.imageState.inputTokenRate}
                imageOutputTokenRate={form.imageState.outputTokenRate}
                imageMatrix={form.imageState.matrix}
                onBillingModeChange={(billingMode) =>
                  form.setImageState((prev) => ({ ...prev, billingMode }))
                }
                onBaseRateChange={(baseRate) => {
                  form.setImageState((prev) => ({ ...prev, baseRate }))
                  form.clearMarginWarning()
                }}
                onInputTokenRateChange={(inputTokenRate) => {
                  form.setImageState((prev) => ({ ...prev, inputTokenRate }))
                  form.clearMarginWarning()
                }}
                onOutputTokenRateChange={(outputTokenRate) => {
                  form.setImageState((prev) => ({ ...prev, outputTokenRate }))
                  form.clearMarginWarning()
                }}
                onAddRow={form.handleAddImageRow}
                onUpdateRow={(id, patch) =>
                  form.setImageState((prev) => ({
                    ...prev,
                    matrix: prev.matrix.map((item) =>
                      item.id === id ? { ...item, ...patch } : item
                    ),
                  }))
                }
                onRemoveRow={(id) =>
                  form.setImageState((prev) => ({
                    ...prev,
                    matrix: prev.matrix.filter((item) => item.id !== id),
                  }))
                }
              />
            )}

            {form.editorMode === 'simple' &&
              (form.modality === 'video' || form.modality === 'audio') && (
                <PricingVersionMediaFields
                  operation={form.operation}
                  symbol={form.symbol}
                  mediaDim={form.mediaState.dim}
                  mediaBaseRate={form.mediaState.baseRate}
                  quantizerMinUnits={form.mediaState.quantizerMinUnits}
                  quantizerStep={form.mediaState.quantizerStep}
                  mediaMatrix={form.mediaState.matrix}
                  onMediaDimChange={(dim) =>
                    form.setMediaState((prev) => ({ ...prev, dim }))
                  }
                  onMediaBaseRateChange={(baseRate) => {
                    form.setMediaState((prev) => ({ ...prev, baseRate }))
                    form.clearMarginWarning()
                  }}
                  onQuantizerMinChange={(quantizerMinUnits) =>
                    form.setMediaState((prev) => ({
                      ...prev,
                      quantizerMinUnits,
                    }))
                  }
                  onQuantizerStepChange={(quantizerStep) =>
                    form.setMediaState((prev) => ({ ...prev, quantizerStep }))
                  }
                  onAddRow={form.handleAddMediaRow}
                  onUpdateRow={(id, patch) =>
                    form.setMediaState((prev) => ({
                      ...prev,
                      matrix: prev.matrix.map((item) =>
                        item.id === id ? { ...item, ...patch } : item
                      ),
                    }))
                  }
                  onRemoveRow={(id) =>
                    form.setMediaState((prev) => ({
                      ...prev,
                      matrix: prev.matrix.filter((item) => item.id !== id),
                    }))
                  }
                />
              )}

            {form.editorMode === 'cost_plus' && (
              <PricingCostPlusFields
                modelId={form.modelId}
                operation={form.operation}
                side={form.side}
                currency={form.currency}
                symbol={form.symbol}
                registry={form.registry}
                state={form.costPlusState}
                onChange={form.handleCostPlusChange}
                onSwitchToFormula={form.handleSwitchCostPlusToFormula}
              />
            )}

            {form.editorMode === 'formula' && (
              <PricingFormulaEditor
                modelId={form.modelId}
                operation={form.operation}
                side={form.side}
                currency={form.currency}
                symbol={form.symbol}
                registry={form.registry}
                state={form.formulaState}
                onChange={form.handleFormulaChange}
                onOperationChange={form.handleOperationChange}
              />
            )}
          </div>

          {form.editorMode === 'simple' &&
            form.side === 'CUSTOMER' &&
            form.modality === 'text' &&
            existingVersions &&
            existingVersions.length > 0 && (
              <PricingSimpleMarginPreview
                existingVersions={existingVersions}
                modelId={form.modelId}
                operation={form.operation}
                currency={form.currency}
                customerInputRaw={
                  form.cliffEnabled
                    ? (form.cliffRows[0]?.input ?? '')
                    : form.textFields.textInput
                }
                customerOutputRaw={
                  form.cliffEnabled
                    ? (form.cliffRows[0]?.output ?? '')
                    : form.textFields.textOutput
                }
                registry={form.registry}
              />
            )}

          <DialogFooter className='shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-7 py-3.5 sm:items-center sm:justify-between'>
            <div className='flex flex-wrap items-center gap-2.5'>
              <Label
                htmlFor='pv-eff-from'
                className='text-[12px] font-medium whitespace-nowrap text-[var(--text-secondary)]'
              >
                {form.modeCopy.effectiveLabel}
              </Label>
              <Input
                id='pv-eff-from'
                type='datetime-local'
                step={1}
                value={form.effectiveFrom}
                onChange={(e) => form.setEffectiveFrom(e.target.value)}
                className='font-mono-tabular h-9 w-56 bg-[var(--bg-surface)] text-[12px]'
              />
            </div>
            <div className='flex items-center justify-end gap-2.5'>
              <Button type='button' variant='outline' onClick={onClose}>
                取消
              </Button>
              <Button
                type='submit'
                variant={form.negativeMargin ? 'destructive' : 'default'}
                disabled={
                  form.isPending ||
                  (Boolean(form.negativeMargin) && !form.confirmNegativeMargin)
                }
              >
                {form.isPending
                  ? '保存中…'
                  : form.negativeMargin
                    ? '确认负毛利并强制发布'
                    : form.modeCopy.submitLabel}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
