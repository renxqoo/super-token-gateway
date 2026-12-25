import { type Dimension } from '@gateway/ai/values'
import { localInputToIso } from '@gateway/console-ui/lib/datetime'
import {
  decimalToAtoms,
  isValidCurrencyAmount,
  type CurrencyRegistry,
} from '@gateway/console-ui/lib/money'
import { type PricingSpec, type Rational } from '@gateway/kernel'
import { type CreatePriceVersionInput, type PricingBasis } from '@/api/pricing'
import { operationModality } from '@/lib/pricing'
import {
  buildFormulaSpecFromCostPlus,
  buildFormulaSpecFromForm,
} from './pricing-formula-helpers'
import {
  WILDCARD_MODEL,
  type PriceVersionFormValues,
} from './pricing-version-initializers'
import {
  applyImagePricingPayload,
  applyMediaPricingPayload,
} from './pricing-version-media-payload'
import { applyTextPricingPayload } from './pricing-version-text-payload'

export {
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
  type PriceVersionFormValues,
  type TextFieldState,
} from './pricing-version-initializers'

export function buildPriceVersionPayload(
  values: PriceVersionFormValues,
  registry: CurrencyRegistry,
  allowNegativeMargin: boolean
): CreatePriceVersionInput {
  const {
    editorMode,
    modelId,
    operation,
    side,
    currency,
    effectiveFrom,
    textFields,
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
    initialVersion,
  } = values
  const preserveInitialRates =
    !initialVersion || initialVersion.currency === currency

  const effectiveIso = effectiveFrom
    ? localInputToIso(effectiveFrom, initialVersion?.effective_from)
    : undefined
  if (effectiveFrom && !effectiveIso) {
    throw new Error('生效时间格式无效')
  }

  if (editorMode === 'cost_plus') {
    if (side === 'SUPPLIER') {
      throw new Error('成本加成模式仅支持客户售价 (CUSTOMER) 侧')
    }
    const formula = buildFormulaSpecFromCostPlus(costPlusState)
    return {
      model_id: modelId === WILDCARD_MODEL ? null : modelId,
      operation,
      side,
      currency,
      basis: 'PROVIDER_USAGE',
      rates: {},
      ceilings: {},
      pricing_spec: { formula },
      ...(effectiveIso ? { effective_from: effectiveIso } : {}),
      source: 'MANUAL',
      ...(allowNegativeMargin ? { allow_negative_margin: true } : {}),
    }
  }

  if (editorMode === 'formula') {
    const formula = buildFormulaSpecFromForm(formulaState)
    return {
      model_id: modelId === WILDCARD_MODEL ? null : modelId,
      operation,
      side,
      currency,
      basis: 'PROVIDER_USAGE',
      rates: {},
      ceilings: {},
      pricing_spec: { formula },
      ...(effectiveIso ? { effective_from: effectiveIso } : {}),
      source: 'MANUAL',
      ...(allowNegativeMargin ? { allow_negative_margin: true } : {}),
    }
  }

  const modality = operationModality(operation)
  const rates: Partial<Record<Dimension, Rational>> = {}
  const pricingSpec: PricingSpec = {}
  let basis: PricingBasis = 'PROVIDER_USAGE'

  if (modality === 'text') {
    applyTextPricingPayload({
      operation,
      currency,
      textFields,
      extraRates: values.extraRates,
      cliffEnabled,
      cliffRows,
      initialVersion,
      preserveInitialRates,
      registry,
      rates,
      pricingSpec,
    })
  } else if (modality === 'image') {
    applyImagePricingPayload({
      currency,
      imageBillingMode,
      imageBaseRate,
      imageInputTokenRate,
      imageOutputTokenRate,
      imageMatrix,
      preserveInitialRates,
      registry,
      rates,
      pricingSpec,
    })
  } else {
    basis = applyMediaPricingPayload({
      currency,
      mediaDim,
      mediaBaseRate,
      quantizerMinUnits,
      quantizerStep,
      mediaMatrix,
      registry,
      rates,
      pricingSpec,
    })
  }

  if (textFields.minCharge.trim()) {
    if (
      !isValidCurrencyAmount(textFields.minCharge, currency, {
        allowZero: true,
        registry,
      })
    ) {
      throw new Error(`单笔最低扣费格式无效（${currency}）`)
    }
    pricingSpec.min_charge_atoms = decimalToAtoms(
      textFields.minCharge,
      currency,
      { allowZero: true, registry }
    )
  }
  if (textFields.maxCharge.trim()) {
    if (
      !isValidCurrencyAmount(textFields.maxCharge, currency, {
        allowZero: true,
        registry,
      })
    ) {
      throw new Error(`单笔最高封顶格式无效（${currency}）`)
    }
    pricingSpec.max_charge_atoms = decimalToAtoms(
      textFields.maxCharge,
      currency,
      { allowZero: true, registry }
    )
  }

  if (
    preserveInitialRates &&
    initialVersion?.pricing_spec.progressive &&
    Object.keys(initialVersion.pricing_spec.progressive).length > 0
  ) {
    pricingSpec.progressive = initialVersion.pricing_spec.progressive
  }

  if (
    Object.keys(rates).length === 0 &&
    !pricingSpec.cliff &&
    (!pricingSpec.matrix || pricingSpec.matrix.length === 0) &&
    !pricingSpec.reasoning_rate &&
    !pricingSpec.progressive
  ) {
    throw new Error('请至少填写一项基础单价、阶梯档位或属性矩阵费率')
  }

  return {
    model_id: modelId === WILDCARD_MODEL ? null : modelId,
    operation,
    side,
    currency,
    basis,
    rates,
    ceilings: {},
    pricing_spec: pricingSpec,
    ...(effectiveIso ? { effective_from: effectiveIso } : {}),
    source: 'MANUAL',
    ...(allowNegativeMargin ? { allow_negative_margin: true } : {}),
  }
}
