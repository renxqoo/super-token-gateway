import {
  defaultUsageForDimension,
  getRateCardInputDimensions,
  type RateUsageInputs,
} from './model-pricing-inputs'
import {
  deriveCardFxAtomRatio,
  evaluateRateCardViaKernel,
  type CostBreakdownItem,
  type CostEstimateResult,
  type RateCardEstimateInput,
} from './model-pricing-snapshot-adapter'

export {
  defaultUsageForDimension,
  deriveCardFxAtomRatio,
  getRateCardInputDimensions,
  type CostBreakdownItem,
  type CostEstimateResult,
  type RateCardEstimateInput,
  type RateUsageInputs,
}

export function estimateRateCardCost(
  input: RateCardEstimateInput
): CostEstimateResult {
  return evaluateRateCardViaKernel(input)
}
