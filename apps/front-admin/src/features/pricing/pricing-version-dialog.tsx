import { useMemo, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { pricingApi } from '@/api'
import { type Dimension } from '@gateway/ai/values'
import { type PricingSide } from '@gateway/kernel'
import { Code2 } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminModel } from '@/api/catalog'
import { type PriceVersionView, type PricingOperation } from '@/api/pricing'
import { describeError } from '@/lib/api-error'
import { isoToLocalInput, localInputToIso } from '@/lib/datetime'
import { currencySymbolFor } from '@/lib/money'
import {
  atomRationalToDisplayRate,
  isPerMillionDimension,
  operationModality,
  parseNegativeMarginDetails,
  type NegativeMarginDetails,
} from '@/lib/pricing'
import { cn } from '@/lib/utils'
import {
  useCurrencies,
  usePlatformDefaultCurrency,
} from '@/hooks/use-currencies'
import { Alert, AlertDescription } from '@/components/ui/alert'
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
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { PricingCostPlusFields } from './pricing-cost-plus-fields'
import { PricingFormulaEditor } from './pricing-formula-editor'
import {
  convertSimpleValuesToFormula,
  createInitialCostPlusState,
  createInitialFormulaState,
  detectInitialEditorMode,
  EXTRA_SIMPLE_DIMENSIONS,
  hasSimpleFormRates,
  type CostPlusFormState,
  type ExtraRateRow,
  type FormulaFormState,
  type PricingEditorMode,
} from './pricing-formula-helpers'
import { PricingNegativeMarginAlert } from './pricing-negative-margin-alert'
import { PricingSimpleMarginPreview } from './pricing-simple-margin-preview'
import {
  PricingVersionImageFields,
  PricingVersionMediaFields,
  type ImageMatrixRow,
  type MediaMatrixRow,
} from './pricing-version-media-fields'
import {
  buildPriceVersionPayload,
  createInitialCliffRows,
  createInitialExtraRates,
  createInitialImageMatrix,
  createInitialMediaMatrix,
  createInitialTextFields,
  defaultMediaDimensionForOperation,
  detectInitialImageBillingMode,
  detectInitialMediaDimension,
  nextPriceRowId,
  WILDCARD_MODEL,
} from './pricing-version-payload'
import {
  DIALOG_MODE_COPY,
  PricingVersionScopeHeader,
  type PriceVersionDialogMode,
} from './pricing-version-scope-header'
import {
  PricingVersionTextFields,
  type CliffRow,
} from './pricing-version-text-fields'

const MODE_HINTS: Record<PricingEditorMode, string> = {
  simple: '可视化录入线性费率、阶梯跳档与多模态属性矩阵',
  cost_plus: '自动锚定基准上游成本并按精确倍率与保底价加成',
  formula: '支持条件分支、自定义指标抽取、显式预扣与异步校准',
}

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
  const queryClient = useQueryClient()
  const { currencies, registry } = useCurrencies()
  const platformDefaultCurrency = usePlatformDefaultCurrency('CNY')
  const scopeLocked = mode === 'adjust' || mode === 'revise'
  const modeCopy = DIALOG_MODE_COPY[mode]

  const initCurrency = initialVersion?.currency ?? platformDefaultCurrency
  const initOp: PricingOperation = initialVersion?.operation ?? '*'
  const initSide: PricingSide = initialVersion?.side ?? 'CUSTOMER'

  const [editorMode, setEditorMode] = useState<PricingEditorMode>(() =>
    detectInitialEditorMode(initialVersion)
  )
  const [formulaTouched, setFormulaTouched] = useState(() =>
    Boolean(initialVersion?.pricing_spec.formula)
  )
  const [formulaState, setFormulaState] = useState<FormulaFormState>(() =>
    createInitialFormulaState(initialVersion)
  )
  const [costPlusState, setCostPlusState] = useState<CostPlusFormState>(() =>
    createInitialCostPlusState(initialVersion)
  )
  const [modelId, setModelId] = useState<string>(
    initialVersion
      ? (initialVersion.model_id ?? WILDCARD_MODEL)
      : (models[0]?.id ?? WILDCARD_MODEL)
  )
  const [operation, setOperation] = useState<PricingOperation>(initOp)
  const [side, setSide] = useState<PricingSide>(initSide)
  const [currencyOverride, setCurrencyOverride] = useState<string | null>(null)
  const currency =
    currencyOverride ??
    (currencies.some((c) => c.code === initCurrency)
      ? initCurrency
      : (currencies[0]?.code ?? 'USD'))
  const setCurrency = setCurrencyOverride
  const [effectiveFrom, setEffectiveFrom] = useState(() =>
    mode === 'revise' && initialVersion?.effective_from
      ? isoToLocalInput(initialVersion.effective_from)
      : ''
  )
  const [textFields, setTextFields] = useState(() =>
    createInitialTextFields(initialVersion, initCurrency, registry)
  )
  const [extraRates, setExtraRates] = useState<ExtraRateRow[]>(() =>
    createInitialExtraRates(initialVersion, initCurrency, registry)
  )
  const [advancedOpen, setAdvancedOpen] = useState(() =>
    Boolean(
      initialVersion?.rates.cache_write_5m_tokens ||
      initialVersion?.rates.cache_write_1h_tokens ||
      initialVersion?.pricing_spec.reasoning_rate ||
      initialVersion?.pricing_spec.cliff ||
      initialVersion?.pricing_spec.min_charge_atoms ||
      initialVersion?.pricing_spec.max_charge_atoms
    )
  )
  const [cliffEnabled, setCliffEnabled] = useState(() =>
    Boolean(initialVersion?.pricing_spec.cliff)
  )
  const [cliffRows, setCliffRows] = useState<CliffRow[]>(() =>
    createInitialCliffRows(initialVersion, initCurrency, registry)
  )

  const [imageBillingMode, setImageBillingMode] = useState<
    'per_image' | 'image_tokens'
  >(() => detectInitialImageBillingMode(initialVersion))
  const [imageBaseRate, setImageBaseRate] = useState(() =>
    atomRationalToDisplayRate(
      initialVersion?.rates.images,
      initCurrency,
      false,
      registry
    )
  )
  const [imageInputTokenRate, setImageInputTokenRate] = useState(() =>
    atomRationalToDisplayRate(
      initialVersion?.rates.image_input_tokens,
      initCurrency,
      true,
      registry
    )
  )
  const [imageOutputTokenRate, setImageOutputTokenRate] = useState(() =>
    atomRationalToDisplayRate(
      initialVersion?.rates.image_output_tokens,
      initCurrency,
      true,
      registry
    )
  )
  const [imageMatrix, setImageMatrix] = useState<ImageMatrixRow[]>(() =>
    createInitialImageMatrix(initialVersion, initCurrency, registry)
  )

  const [mediaDim, setMediaDim] = useState<Dimension>(() =>
    detectInitialMediaDimension(initialVersion, initOp)
  )
  const [mediaBaseRate, setMediaBaseRate] = useState(() => {
    const dim = defaultMediaDimensionForOperation(initOp)
    return atomRationalToDisplayRate(
      initialVersion?.rates[dim],
      initCurrency,
      isPerMillionDimension(dim),
      registry
    )
  })
  const [quantizerMinUnits, setQuantizerMinUnits] = useState(
    () => initialVersion?.pricing_spec.quantizers?.[mediaDim]?.min_units ?? ''
  )
  const [quantizerStep, setQuantizerStep] = useState(
    () => initialVersion?.pricing_spec.quantizers?.[mediaDim]?.step ?? ''
  )
  const [mediaMatrix, setMediaMatrix] = useState<MediaMatrixRow[]>(() =>
    createInitialMediaMatrix(initialVersion, initCurrency, mediaDim, registry)
  )

  const [error, setError] = useState<string | null>(null)
  const [negativeMargin, setNegativeMargin] =
    useState<NegativeMarginDetails | null>(null)
  const [confirmNegativeMargin, setConfirmNegativeMargin] = useState(false)

  const modality = operationModality(operation)
  const symbol = currencySymbolFor(currency, registry)
  const availableCurrencies = useMemo(
    () =>
      side === 'SUPPLIER'
        ? currencies.filter((item) => item.code !== 'POINTS')
        : currencies,
    [currencies, side]
  )
  const activeCurrencyMeta = useMemo(
    () => currencies.find((item) => item.code === currency),
    [currencies, currency]
  )
  const modelActiveVersions = useMemo(() => {
    if (!existingVersions || existingVersions.length === 0) return []
    const targetId = modelId === WILDCARD_MODEL ? null : modelId
    return existingVersions.filter((item) => item.model_id === targetId)
  }, [existingVersions, modelId])

  function clearMarginWarning() {
    if (negativeMargin) {
      setNegativeMargin(null)
      setConfirmNegativeMargin(false)
    }
  }

  function convertCurrentSimpleToFormula(): FormulaFormState {
    return convertSimpleValuesToFormula({
      operation,
      textFields,
      extraRates,
      cliffEnabled,
      cliffRows,
      imageBillingMode,
      imageBaseRate,
      imageInputTokenRate,
      imageOutputTokenRate,
      imageMatrix,
      mediaDim,
      mediaBaseRate,
      quantizerMinUnits,
      quantizerStep,
      mediaMatrix,
    })
  }

  const mutation = useMutation({
    mutationFn: async (allowNegativeMargin: boolean) => {
      const payload = buildPriceVersionPayload(
        {
          editorMode,
          modelId,
          operation,
          side,
          currency,
          effectiveFrom,
          textFields,
          extraRates,
          cliffEnabled,
          cliffRows,
          imageBillingMode,
          imageBaseRate,
          imageInputTokenRate,
          imageOutputTokenRate,
          imageMatrix,
          mediaDim,
          mediaBaseRate,
          quantizerMinUnits,
          quantizerStep,
          mediaMatrix,
          formulaState,
          costPlusState,
        },
        registry,
        allowNegativeMargin
      )
      if (mode === 'revise' && initialVersion) {
        const preservedEffective = effectiveFrom
          ? localInputToIso(effectiveFrom, initialVersion.effective_from)
          : undefined
        return pricingApi.revisePriceVersion(initialVersion.id, {
          ...payload,
          ...(preservedEffective ? { effective_from: preservedEffective } : {}),
        })
      }
      return pricingApi.createPriceVersion(payload)
    },
    onSuccess: () => {
      toast.success(modeCopy.successToast)
      void queryClient.invalidateQueries({
        queryKey: ['admin-pricing-versions'],
      })
      onClose()
    },
    onError: (err) => {
      const info = describeError(err)
      if (info.status === 422 && info.code === 'negative_margin_detected') {
        setNegativeMargin(parseNegativeMarginDetails(info.details))
        setConfirmNegativeMargin(false)
        setError(info.message)
        return
      }
      setError(info.message)
    },
  })

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='flex max-h-[92vh] flex-col gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-[1140px]'>
        <DialogHeader className='shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-7 py-4'>
          <div className='flex flex-wrap items-center gap-3'>
            <DialogTitle className='pe-0 text-[16px]'>
              {modeCopy.title}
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
          onSubmit={(event) => {
            event.preventDefault()
            setError(null)
            mutation.mutate(Boolean(negativeMargin && confirmNegativeMargin))
          }}
          className='flex min-h-0 flex-1 flex-col overflow-hidden'
        >
          <div className='min-w-0 flex-1 space-y-5 overflow-y-auto px-7 py-5'>
            {negativeMargin && (
              <PricingNegativeMarginAlert
                details={negativeMargin}
                confirmed={confirmNegativeMargin}
                registry={registry}
                onConfirmedChange={setConfirmNegativeMargin}
              />
            )}

            {error && !negativeMargin && (
              <Alert variant='destructive'>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}

            <PricingVersionScopeHeader
              mode={mode}
              initialVersion={initialVersion}
              scopeLocked={scopeLocked}
              models={models}
              modelId={modelId}
              operation={operation}
              side={side}
              currency={currency}
              availableCurrencies={availableCurrencies}
              activeCurrencyMeta={activeCurrencyMeta}
              modelActiveVersions={modelActiveVersions}
              registry={registry}
              onModelChange={(value) => {
                setModelId(value)
                clearMarginWarning()
              }}
              onOperationChange={(nextOp) => {
                setOperation(nextOp)
                setMediaDim(defaultMediaDimensionForOperation(nextOp))
                clearMarginWarning()
              }}
              onSideChange={(nextSide) => {
                setSide(nextSide)
                if (nextSide === 'SUPPLIER') {
                  if (editorMode === 'cost_plus') {
                    setEditorMode('simple')
                  }
                  if (currency === 'POINTS') {
                    const fallback =
                      currencies.find((c) => c.code === 'USD')?.code ??
                      currencies.find((c) => c.code !== 'POINTS')?.code ??
                      'USD'
                    setCurrency(fallback)
                  }
                }
                clearMarginWarning()
              }}
              onCurrencyChange={(value) => {
                setCurrency(value)
                clearMarginWarning()
              }}
            />

            <div className='flex flex-wrap items-center justify-between gap-3'>
              <div
                className='inline-flex rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-1'
                role='tablist'
                aria-label='定价录入模式'
              >
                {(
                  [
                    { id: 'simple', label: '简单模式' },
                    { id: 'cost_plus', label: '成本加成' },
                    { id: 'formula', label: '公式模式' },
                  ] as const
                ).map((tab) => {
                  const disabled = tab.id === 'cost_plus' && side === 'SUPPLIER'
                  const active = editorMode === tab.id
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
                      onClick={() => {
                        if (
                          tab.id === 'formula' &&
                          editorMode === 'simple' &&
                          !formulaTouched &&
                          hasSimpleFormRates({
                            operation,
                            textFields,
                            extraRates,
                            cliffEnabled,
                            imageBaseRate,
                            imageInputTokenRate,
                            imageOutputTokenRate,
                            imageMatrix,
                            mediaBaseRate,
                            mediaMatrix,
                          })
                        ) {
                          setFormulaState(convertCurrentSimpleToFormula())
                        }
                        setEditorMode(tab.id)
                        clearMarginWarning()
                        setError(null)
                      }}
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
                  {MODE_HINTS[editorMode]}
                </span>
                {editorMode === 'simple' && (
                  <Button
                    type='button'
                    size='sm'
                    variant='outline'
                    className='h-8 gap-1.5 text-[12px]'
                    onClick={() => {
                      setFormulaState(convertCurrentSimpleToFormula())
                      setFormulaTouched(true)
                      setEditorMode('formula')
                      clearMarginWarning()
                      setError(null)
                    }}
                  >
                    <Code2 className='size-3.5' /> 转为公式
                  </Button>
                )}
              </div>
            </div>

            {editorMode === 'simple' && modality === 'text' && (
              <PricingVersionTextFields
                operation={operation}
                currency={currency}
                symbol={symbol}
                {...textFields}
                advancedOpen={advancedOpen}
                cliffEnabled={cliffEnabled}
                cliffRows={cliffRows}
                extraRates={extraRates}
                onChangeField={(field, value) => {
                  setTextFields((prev) => ({ ...prev, [field]: value }))
                  clearMarginWarning()
                }}
                onAdvancedOpenChange={setAdvancedOpen}
                onCliffEnabledChange={(checked) => {
                  setCliffEnabled(checked)
                  clearMarginWarning()
                }}
                onUpdateCliffRow={(id, patch) => {
                  setCliffRows((prev) =>
                    prev.map((item) =>
                      item.id === id ? { ...item, ...patch } : item
                    )
                  )
                  clearMarginWarning()
                }}
                onAddCliffRow={() =>
                  setCliffRows((prev) => [
                    ...prev,
                    {
                      id: nextPriceRowId('cliff'),
                      minDriver: '200000',
                      input: '',
                      output: '',
                      cacheRead: '',
                      reasoning: '',
                    },
                  ])
                }
                onRemoveCliffRow={(id) =>
                  setCliffRows((prev) => prev.filter((item) => item.id !== id))
                }
                onAddExtraRate={() => {
                  setExtraRates((prev) => {
                    const used = new Set(prev.map((r) => r.dimension))
                    const nextDim =
                      EXTRA_SIMPLE_DIMENSIONS.find((d) => !used.has(d.value))
                        ?.value ?? 'requests'
                    return [
                      ...prev,
                      {
                        id: nextPriceRowId('extra'),
                        dimension: nextDim,
                        rate: '',
                      },
                    ]
                  })
                  clearMarginWarning()
                }}
                onUpdateExtraRate={(id, patch) => {
                  setExtraRates((prev) =>
                    prev.map((item) =>
                      item.id === id ? { ...item, ...patch } : item
                    )
                  )
                  clearMarginWarning()
                }}
                onRemoveExtraRate={(id) => {
                  setExtraRates((prev) => prev.filter((item) => item.id !== id))
                  clearMarginWarning()
                }}
              />
            )}

            {editorMode === 'simple' && modality === 'image' && (
              <PricingVersionImageFields
                symbol={symbol}
                imageBillingMode={imageBillingMode}
                imageBaseRate={imageBaseRate}
                imageInputTokenRate={imageInputTokenRate}
                imageOutputTokenRate={imageOutputTokenRate}
                imageMatrix={imageMatrix}
                onBillingModeChange={setImageBillingMode}
                onBaseRateChange={(val) => {
                  setImageBaseRate(val)
                  clearMarginWarning()
                }}
                onInputTokenRateChange={(val) => {
                  setImageInputTokenRate(val)
                  clearMarginWarning()
                }}
                onOutputTokenRateChange={(val) => {
                  setImageOutputTokenRate(val)
                  clearMarginWarning()
                }}
                onAddRow={() =>
                  setImageMatrix((prev) => [
                    ...prev,
                    {
                      id: nextPriceRowId('img'),
                      size: '1024x1024',
                      imageSizeTier: '',
                      quality: 'high',
                      background: '',
                      rate: '',
                    },
                  ])
                }
                onUpdateRow={(id, patch) =>
                  setImageMatrix((prev) =>
                    prev.map((item) =>
                      item.id === id ? { ...item, ...patch } : item
                    )
                  )
                }
                onRemoveRow={(id) =>
                  setImageMatrix((prev) =>
                    prev.filter((item) => item.id !== id)
                  )
                }
              />
            )}

            {editorMode === 'simple' &&
              (modality === 'video' || modality === 'audio') && (
                <PricingVersionMediaFields
                  operation={operation}
                  symbol={symbol}
                  mediaDim={mediaDim}
                  mediaBaseRate={mediaBaseRate}
                  quantizerMinUnits={quantizerMinUnits}
                  quantizerStep={quantizerStep}
                  mediaMatrix={mediaMatrix}
                  onMediaDimChange={setMediaDim}
                  onMediaBaseRateChange={(val) => {
                    setMediaBaseRate(val)
                    clearMarginWarning()
                  }}
                  onQuantizerMinChange={setQuantizerMinUnits}
                  onQuantizerStepChange={setQuantizerStep}
                  onAddRow={() =>
                    setMediaMatrix((prev) => [
                      ...prev,
                      {
                        id: nextPriceRowId('med'),
                        resolution: modality === 'video' ? '1080p' : '',
                        hasAudio: modality === 'video' ? 'true' : 'any',
                        aspectRatio: '',
                        voice: '',
                        rate: '',
                      },
                    ])
                  }
                  onUpdateRow={(id, patch) =>
                    setMediaMatrix((prev) =>
                      prev.map((item) =>
                        item.id === id ? { ...item, ...patch } : item
                      )
                    )
                  }
                  onRemoveRow={(id) =>
                    setMediaMatrix((prev) =>
                      prev.filter((item) => item.id !== id)
                    )
                  }
                />
              )}

            {editorMode === 'cost_plus' && (
              <PricingCostPlusFields
                modelId={modelId}
                operation={operation}
                side={side}
                currency={currency}
                symbol={symbol}
                registry={registry}
                state={costPlusState}
                onChange={(patch) => {
                  setCostPlusState((prev) => ({ ...prev, ...patch }))
                  clearMarginWarning()
                }}
                onSwitchToFormula={(expr) => {
                  setFormulaState((prev) => ({
                    ...prev,
                    expr,
                    asyncCalibrate: costPlusState.asyncCalibrate,
                  }))
                  setFormulaTouched(true)
                  setEditorMode('formula')
                  clearMarginWarning()
                }}
              />
            )}

            {editorMode === 'formula' && (
              <PricingFormulaEditor
                modelId={modelId}
                operation={operation}
                side={side}
                currency={currency}
                symbol={symbol}
                registry={registry}
                state={formulaState}
                onChange={(patch) => {
                  setFormulaTouched(true)
                  setFormulaState((prev) => ({ ...prev, ...patch }))
                  clearMarginWarning()
                }}
                onOperationChange={(nextOp) => {
                  setOperation(nextOp)
                  setMediaDim(defaultMediaDimensionForOperation(nextOp))
                  clearMarginWarning()
                }}
              />
            )}
          </div>

          {editorMode === 'simple' &&
            side === 'CUSTOMER' &&
            modality === 'text' &&
            existingVersions &&
            existingVersions.length > 0 && (
              <PricingSimpleMarginPreview
                existingVersions={existingVersions}
                modelId={modelId}
                operation={operation}
                currency={currency}
                customerInputRaw={
                  cliffEnabled
                    ? (cliffRows[0]?.input ?? '')
                    : textFields.textInput
                }
                customerOutputRaw={
                  cliffEnabled
                    ? (cliffRows[0]?.output ?? '')
                    : textFields.textOutput
                }
                registry={registry}
              />
            )}

          <DialogFooter className='shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-7 py-3.5 sm:items-center sm:justify-between'>
            <div className='flex flex-wrap items-center gap-2.5'>
              <Label
                htmlFor='pv-eff-from'
                className='text-[12px] font-medium whitespace-nowrap text-[var(--text-secondary)]'
              >
                {modeCopy.effectiveLabel}
              </Label>
              <Input
                id='pv-eff-from'
                type='datetime-local'
                value={effectiveFrom}
                onChange={(e) => setEffectiveFrom(e.target.value)}
                className='font-mono-tabular h-9 w-56 bg-[var(--bg-surface)] text-[12px]'
              />
            </div>
            <div className='flex items-center justify-end gap-2.5'>
              <Button type='button' variant='outline' onClick={onClose}>
                取消
              </Button>
              <Button
                type='submit'
                variant={negativeMargin ? 'destructive' : 'default'}
                disabled={
                  mutation.isPending ||
                  (Boolean(negativeMargin) && !confirmNegativeMargin)
                }
              >
                {mutation.isPending
                  ? '保存中…'
                  : negativeMargin
                    ? '确认负毛利并强制发布'
                    : modeCopy.submitLabel}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
