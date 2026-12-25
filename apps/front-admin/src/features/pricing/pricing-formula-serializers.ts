import {
  type FormulaCustomExtractor,
  type FormulaDisplaySummary,
  type FormulaSpec,
} from '@gateway/kernel'
import { type PriceVersionView } from '@/api/pricing'
import {
  nextFormulaRowId,
  type CostPlusFormState,
  type FormulaFormState,
  type PricingEditorMode,
} from './pricing-formula-catalog'

const POSITIVE_NUM_RE = /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:\/[1-9][0-9]*)?$/

export function detectInitialEditorMode(
  initialVersion: PriceVersionView | null | undefined
): PricingEditorMode {
  const formula = initialVersion?.pricing_spec.formula
  if (!formula) return 'simple'
  return formula.mode === 'cost_plus' ? 'cost_plus' : 'formula'
}

export function createInitialFormulaState(
  initialVersion: PriceVersionView | null | undefined
): FormulaFormState {
  const formula = initialVersion?.pricing_spec.formula
  return {
    expr:
      formula?.expr ?? 'input_tokens / 1e6 * 2.0 + output_tokens / 1e6 * 8.0',
    reserveExpr: formula?.reserve_expr ?? '',
    asyncCalibrate: Boolean(formula?.async_calibrate),
    displayPrompt: formula?.display_summary?.prompt ?? '',
    displayCompletion: formula?.display_summary?.completion ?? '',
    displayUnitLabel: formula?.display_summary?.unit_label ?? '',
    customExtractors: (formula?.custom_extractors ?? []).map((ext) => ({
      id: nextFormulaRowId('ext'),
      name: ext.name,
      source: ext.source,
      path: ext.path,
      defaultValue: ext.default_value ?? '',
      ceiling: ext.ceiling ?? '',
    })),
  }
}

export function createInitialCostPlusState(
  initialVersion: PriceVersionView | null | undefined
): CostPlusFormState {
  const formula = initialVersion?.pricing_spec.formula
  if (formula?.mode === 'cost_plus') {
    const compact = formula.expr.trim().replace(/\s+/g, ' ')
    const withMin =
      /^max\(\s*([0-9./]+)\s*,\s*supplier_cost\s*\*\s*([0-9./]+)(?:\s*\+\s*([0-9./]+))?\s*\)$/.exec(
        compact
      )
    if (withMin) {
      return {
        minCharge: withMin[1] ?? '',
        multiplier: withMin[2] ?? '1.20',
        fixedFee: withMin[3] ?? '',
        asyncCalibrate: Boolean(formula.async_calibrate),
      }
    }
    const plain =
      /^supplier_cost\s*\*\s*([0-9./]+)(?:\s*\+\s*([0-9./]+))?$/.exec(compact)
    if (plain) {
      return {
        multiplier: plain[1] ?? '1.20',
        fixedFee: plain[2] ?? '',
        minCharge: '',
        asyncCalibrate: Boolean(formula.async_calibrate),
      }
    }
  }
  return {
    multiplier: '1.20',
    fixedFee: '',
    minCharge: '',
    asyncCalibrate: false,
  }
}

function normalizeLiteral(
  raw: string,
  fieldLabel: string,
  requirePositive: boolean
): string {
  const trimmed = raw.trim()
  if (!POSITIVE_NUM_RE.test(trimmed)) {
    throw new Error(`${fieldLabel}必须为非负数字或正分数（如 1.25 或 5/4）`)
  }
  if (requirePositive && /^0(?:\.0+)?(?:\/[1-9][0-9]*)?$/.test(trimmed)) {
    throw new Error(`${fieldLabel}必须大于 0`)
  }
  return trimmed
}

export function buildCostPlusFormulaExpr(state: CostPlusFormState): string {
  const mul = normalizeLiteral(state.multiplier, '加价倍率', true)
  const core = state.fixedFee.trim()
    ? `supplier_cost * ${mul} + ${normalizeLiteral(state.fixedFee, '固定附加费', false)}`
    : `supplier_cost * ${mul}`
  if (state.minCharge.trim()) {
    const minVal = normalizeLiteral(state.minCharge, '最低保底价', false)
    return `max(${minVal}, ${core})`
  }
  return core
}

export function buildFormulaSpecFromCostPlus(
  state: CostPlusFormState
): FormulaSpec {
  const expr = buildCostPlusFormulaExpr(state)
  return {
    version: 1,
    mode: 'cost_plus',
    expr,
    ...(state.asyncCalibrate ? { async_calibrate: true } : {}),
  }
}

export function buildFormulaSpecFromForm(state: FormulaFormState): FormulaSpec {
  const expr = state.expr.trim()
  if (!expr) {
    throw new Error('请填写定价公式表达式')
  }
  const customExtractors: FormulaCustomExtractor[] = state.customExtractors.map(
    (row, idx) => {
      const name = row.name.trim()
      const path = row.path.trim()
      if (!/^[a-z][a-z0-9_]{0,31}$/.test(name)) {
        throw new Error(
          `自定义提取器第 ${idx + 1} 项变量名无效（需小写字母开头，仅含字母/数字/下划线）`
        )
      }
      if (!path) {
        throw new Error(`自定义提取器 ${name} 必须填写 JSON 路径`)
      }
      if (row.source === 'response' && !row.ceiling.trim()) {
        throw new Error(
          `响应提取器 custom.${name} 必须填写预扣上限（ceiling）以防止欠扣`
        )
      }
      return {
        name,
        source: row.source,
        path,
        ...(row.defaultValue.trim()
          ? { default_value: row.defaultValue.trim() }
          : {}),
        ...(row.ceiling.trim() ? { ceiling: row.ceiling.trim() } : {}),
      }
    }
  )

  const displaySummary: FormulaDisplaySummary = {
    ...(state.displayPrompt.trim()
      ? { prompt: state.displayPrompt.trim() }
      : {}),
    ...(state.displayCompletion.trim()
      ? { completion: state.displayCompletion.trim() }
      : {}),
    ...(state.displayUnitLabel.trim()
      ? { unit_label: state.displayUnitLabel.trim() }
      : {}),
  }

  return {
    version: 1,
    mode: 'expression',
    expr,
    ...(state.reserveExpr.trim()
      ? { reserve_expr: state.reserveExpr.trim() }
      : {}),
    ...(customExtractors.length > 0
      ? { custom_extractors: customExtractors }
      : {}),
    ...(Object.keys(displaySummary).length > 0
      ? { display_summary: displaySummary }
      : {}),
    ...(state.asyncCalibrate ? { async_calibrate: true } : {}),
  }
}
