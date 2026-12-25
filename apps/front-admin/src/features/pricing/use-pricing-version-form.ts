import { useMemo, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { pricingApi } from '@/api'
import {
  isoToLocalInput,
  localInputToIso,
} from '@gateway/console-ui/lib/datetime'
import { currencySymbolFor } from '@gateway/console-ui/lib/money'
import { type PricingSide } from '@gateway/kernel'
import { toast } from 'sonner'
import { type AdminModel } from '@/api/catalog'
import { type PriceVersionView, type PricingOperation } from '@/api/pricing'
import { describeError } from '@/lib/api-error'
import {
  operationModality,
  parseNegativeMarginDetails,
  type NegativeMarginDetails,
} from '@/lib/pricing'
import {
  useCurrencies,
  usePlatformDefaultCurrency,
} from '@/hooks/use-currencies'
import {
  convertSimpleValuesToFormula,
  createInitialCostPlusState,
  createInitialFormulaState,
  detectInitialEditorMode,
  hasSimpleFormRates,
  type CostPlusFormState,
  type ExtraRateRow,
  type FormulaFormState,
  type PricingEditorMode,
} from './pricing-formula-helpers'
import {
  DIALOG_MODE_COPY,
  type PriceVersionDialogMode,
} from './pricing-version-dialog-meta'
import {
  createDefaultCliffRow,
  createDefaultExtraRate,
  createDefaultImageRow,
  createDefaultMediaRow,
  createInitialImageState,
  createInitialMediaState,
  type ImagePricingState,
  type MediaPricingState,
} from './pricing-version-form-init'
import {
  buildPriceVersionPayload,
  createInitialCliffRows,
  createInitialExtraRates,
  createInitialTextFields,
  defaultMediaDimensionForOperation,
  type TextFieldState,
  WILDCARD_MODEL,
} from './pricing-version-payload'
import { type CliffRow } from './pricing-version-text-fields'

export function usePricingVersionForm({
  models,
  initialVersion,
  existingVersions,
  mode,
  onClose,
}: {
  models: readonly AdminModel[]
  initialVersion?: PriceVersionView | null
  existingVersions?: readonly PriceVersionView[]
  mode: PriceVersionDialogMode
  onClose: () => void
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

  const [effectiveFrom, setEffectiveFrom] = useState(() =>
    mode === 'revise' && initialVersion?.effective_from
      ? isoToLocalInput(initialVersion.effective_from)
      : ''
  )
  const [textFields, setTextFields] = useState<TextFieldState>(() =>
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
  const [imageState, setImageState] = useState<ImagePricingState>(() =>
    createInitialImageState(initialVersion, initCurrency, registry)
  )
  const [mediaState, setMediaState] = useState<MediaPricingState>(() =>
    createInitialMediaState(initialVersion, initOp, initCurrency, registry)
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
      cliffDriver: initialVersion?.pricing_spec.cliff?.driver,
      cliffRows,
      imageBillingMode: imageState.billingMode,
      imageBaseRate: imageState.baseRate,
      imageInputTokenRate: imageState.inputTokenRate,
      imageOutputTokenRate: imageState.outputTokenRate,
      imageMatrix: imageState.matrix,
      mediaDim: mediaState.dim,
      mediaBaseRate: mediaState.baseRate,
      quantizerMinUnits: mediaState.quantizerMinUnits,
      quantizerStep: mediaState.quantizerStep,
      mediaMatrix: mediaState.matrix,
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
          imageBillingMode: imageState.billingMode,
          imageBaseRate: imageState.baseRate,
          imageInputTokenRate: imageState.inputTokenRate,
          imageOutputTokenRate: imageState.outputTokenRate,
          imageMatrix: imageState.matrix,
          mediaDim: mediaState.dim,
          mediaBaseRate: mediaState.baseRate,
          quantizerMinUnits: mediaState.quantizerMinUnits,
          quantizerStep: mediaState.quantizerStep,
          mediaMatrix: mediaState.matrix,
          formulaState,
          costPlusState,
          initialVersion,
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

  function handleSideChange(nextSide: PricingSide) {
    setSide(nextSide)
    if (nextSide === 'SUPPLIER') {
      if (editorMode === 'cost_plus') setEditorMode('simple')
      if (currency === 'POINTS') {
        const fallback =
          currencies.find((c) => c.code === 'USD')?.code ??
          currencies.find((c) => c.code !== 'POINTS')?.code ??
          'USD'
        setCurrencyOverride(fallback)
      }
    }
    clearMarginWarning()
  }

  function handleEditorModeTabClick(nextMode: PricingEditorMode) {
    if (
      nextMode === 'formula' &&
      editorMode === 'simple' &&
      !formulaTouched &&
      hasSimpleFormRates({
        operation,
        textFields,
        extraRates,
        cliffEnabled,
        imageBaseRate: imageState.baseRate,
        imageInputTokenRate: imageState.inputTokenRate,
        imageOutputTokenRate: imageState.outputTokenRate,
        imageMatrix: imageState.matrix,
        mediaBaseRate: mediaState.baseRate,
        mediaMatrix: mediaState.matrix,
      })
    ) {
      setFormulaState(convertCurrentSimpleToFormula())
    }
    setEditorMode(nextMode)
    clearMarginWarning()
    setError(null)
  }

  return {
    registry,
    scopeLocked,
    modeCopy,
    modality,
    symbol,
    availableCurrencies,
    activeCurrencyMeta,
    modelActiveVersions,
    editorMode,
    modelId,
    operation,
    side,
    currency,
    effectiveFrom,
    setEffectiveFrom,
    textFields,
    extraRates,
    advancedOpen,
    setAdvancedOpen,
    cliffEnabled,
    cliffRows,
    imageState,
    setImageState,
    mediaState,
    setMediaState,
    formulaState,
    costPlusState,
    error,
    negativeMargin,
    confirmNegativeMargin,
    setConfirmNegativeMargin,
    isPending: mutation.isPending,
    clearMarginWarning,
    handleModelChange: (value: string) => {
      setModelId(value)
      clearMarginWarning()
    },
    handleOperationChange: (nextOp: PricingOperation) => {
      setOperation(nextOp)
      setMediaState((prev) => ({
        ...prev,
        dim: defaultMediaDimensionForOperation(nextOp),
      }))
      clearMarginWarning()
    },
    handleSideChange,
    handleCurrencyChange: (value: string) => {
      setCurrencyOverride(value)
      clearMarginWarning()
    },
    handleEditorModeTabClick,
    handleConvertSimpleToFormula: () => {
      setFormulaState(convertCurrentSimpleToFormula())
      setFormulaTouched(true)
      setEditorMode('formula')
      clearMarginWarning()
      setError(null)
    },
    handleChangeTextField: (field: keyof TextFieldState, value: string) => {
      setTextFields((prev) => ({ ...prev, [field]: value }))
      clearMarginWarning()
    },
    handleCliffEnabledChange: (checked: boolean) => {
      setCliffEnabled(checked)
      clearMarginWarning()
    },
    handleAddCliffRow: () =>
      setCliffRows((prev) => [...prev, createDefaultCliffRow()]),
    handleUpdateCliffRow: (id: string, patch: Partial<CliffRow>) => {
      setCliffRows((prev) =>
        prev.map((item) => (item.id === id ? { ...item, ...patch } : item))
      )
      clearMarginWarning()
    },
    handleRemoveCliffRow: (id: string) =>
      setCliffRows((prev) => prev.filter((item) => item.id !== id)),
    handleAddExtraRate: () => {
      setExtraRates((prev) => [...prev, createDefaultExtraRate(prev)])
      clearMarginWarning()
    },
    handleUpdateExtraRate: (id: string, patch: Partial<ExtraRateRow>) => {
      setExtraRates((prev) =>
        prev.map((item) => (item.id === id ? { ...item, ...patch } : item))
      )
      clearMarginWarning()
    },
    handleRemoveExtraRate: (id: string) => {
      setExtraRates((prev) => prev.filter((item) => item.id !== id))
      clearMarginWarning()
    },
    handleAddImageRow: () =>
      setImageState((prev) => ({
        ...prev,
        matrix: [...prev.matrix, createDefaultImageRow()],
      })),
    handleAddMediaRow: () =>
      setMediaState((prev) => ({
        ...prev,
        matrix: [...prev.matrix, createDefaultMediaRow(modality)],
      })),
    handleCostPlusChange: (patch: Partial<CostPlusFormState>) => {
      setCostPlusState((prev) => ({ ...prev, ...patch }))
      clearMarginWarning()
    },
    handleSwitchCostPlusToFormula: (expr: string) => {
      setFormulaState((prev) => ({
        ...prev,
        expr,
        asyncCalibrate: costPlusState.asyncCalibrate,
      }))
      setFormulaTouched(true)
      setEditorMode('formula')
      clearMarginWarning()
    },
    handleFormulaChange: (patch: Partial<FormulaFormState>) => {
      setFormulaTouched(true)
      setFormulaState((prev) => ({ ...prev, ...patch }))
      clearMarginWarning()
    },
    handleSubmit: (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      setError(null)
      mutation.mutate(Boolean(negativeMargin && confirmNegativeMargin))
    },
  }
}
