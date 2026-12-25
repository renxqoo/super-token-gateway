import {
  type ExecutionMode,
  type PricingSide,
  type TimeWindow,
} from '@gateway/kernel'
import {
  type PriceVersionView,
  type PricingModifierMatch,
  type PricingOperation,
} from '@/api/pricing'
import { splitTimeWindow } from '@/lib/pricing'
import { MODIFIER_ANY_VALUE } from './pricing-modifier-match-fields'

export type ModifierMatchFieldsState = {
  matchSide: string
  matchCurrency: string
  matchModel: string
  matchOperation: string
  matchExecMode: string
  matchOrgId: string
  matchChannelId: string
  matchCustomerGroup: string
}

export type ModifierPresetId = 'deepseek' | 'night' | 'batch'

export const MODIFIER_PRESETS: readonly {
  readonly id: ModifierPresetId
  readonly label: string
}[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek 闲时五折（北京时间 00:30–08:30）',
  },
  { id: 'night', label: '夜间八折（22:00–06:00）' },
  { id: 'batch', label: 'Batch 批量五折' },
]

export function isModifierRateCardCompatible(
  pv: PriceVersionView,
  match: Pick<
    ModifierMatchFieldsState,
    'matchSide' | 'matchModel' | 'matchOperation'
  >,
  modelPublicIdById: ReadonlyMap<string, string>
): boolean {
  if (
    pv.cancelled_at ||
    pv.lifecycle_status === 'CANCELLED' ||
    pv.lifecycle_status === 'RETIRED'
  ) {
    return false
  }
  if (match.matchSide !== MODIFIER_ANY_VALUE && pv.side !== match.matchSide) {
    return false
  }
  if (pv.model_id !== null) {
    if (match.matchModel === MODIFIER_ANY_VALUE || match.matchModel === '*') {
      return false
    }
    const cardModelPublicId = modelPublicIdById.get(pv.model_id)
    if (cardModelPublicId !== match.matchModel) {
      return false
    }
  }
  if (pv.operation !== '*') {
    if (
      match.matchOperation === MODIFIER_ANY_VALUE ||
      match.matchOperation === '*'
    ) {
      return false
    }
    if (pv.operation !== match.matchOperation) {
      return false
    }
  }
  return true
}

export function buildModifierPresetPatch(preset: ModifierPresetId): {
  name: string
  multiplierInput: string
  tz?: string
  startTime?: string
  endTime?: string
  selectedDays?: number[]
  timeWindows: TimeWindow[]
  matchExecMode: string
} {
  if (preset === 'deepseek') {
    return {
      name: 'DeepSeek 闲时五折（北京时间 00:30–08:30）',
      multiplierInput: '0.5',
      tz: 'Asia/Shanghai',
      startTime: '00:30',
      endTime: '08:30',
      selectedDays: [],
      timeWindows: splitTimeWindow({
        timezone: 'Asia/Shanghai',
        startTime: '00:30',
        endTime: '08:30',
      }),
      matchExecMode: MODIFIER_ANY_VALUE,
    }
  }
  if (preset === 'night') {
    return {
      name: '夜间八折（22:00–06:00）',
      multiplierInput: '0.8',
      tz: 'Asia/Shanghai',
      startTime: '22:00',
      endTime: '06:00',
      selectedDays: [],
      timeWindows: splitTimeWindow({
        timezone: 'Asia/Shanghai',
        startTime: '22:00',
        endTime: '06:00',
      }),
      matchExecMode: MODIFIER_ANY_VALUE,
    }
  }
  return {
    name: 'Batch 批量五折',
    multiplierInput: '0.5',
    timeWindows: [],
    matchExecMode: 'BATCH',
  }
}

export function buildModifierMatchPayload(
  matchFields: ModifierMatchFieldsState,
  initialMatch?: PricingModifierMatch | null
): PricingModifierMatch {
  const match: PricingModifierMatch = {}
  if (initialMatch?.region !== undefined) {
    match.region = initialMatch.region
  }
  if (initialMatch?.service_tier !== undefined) {
    match.service_tier = initialMatch.service_tier
  }
  if (initialMatch?.upstream_account_id !== undefined) {
    match.upstream_account_id = initialMatch.upstream_account_id
  }
  if (initialMatch?.attrs !== undefined) {
    match.attrs = initialMatch.attrs
  }
  if (matchFields.matchSide !== MODIFIER_ANY_VALUE) {
    match.side = matchFields.matchSide as PricingSide
  }
  if (matchFields.matchCurrency !== MODIFIER_ANY_VALUE) {
    match.currency = matchFields.matchCurrency
  }
  if (matchFields.matchModel !== MODIFIER_ANY_VALUE) {
    match.model = matchFields.matchModel
  }
  if (matchFields.matchOperation !== MODIFIER_ANY_VALUE) {
    match.operation = matchFields.matchOperation as PricingOperation
  }
  if (matchFields.matchExecMode !== MODIFIER_ANY_VALUE) {
    match.execution_mode = matchFields.matchExecMode as ExecutionMode
  }
  if (matchFields.matchOrgId !== MODIFIER_ANY_VALUE) {
    match.organization_id = matchFields.matchOrgId
  }
  if (matchFields.matchChannelId !== MODIFIER_ANY_VALUE) {
    match.channel_id = matchFields.matchChannelId
  }
  if (matchFields.matchCustomerGroup.trim()) {
    match.customer_group_id = matchFields.matchCustomerGroup.trim()
  }
  return match
}
