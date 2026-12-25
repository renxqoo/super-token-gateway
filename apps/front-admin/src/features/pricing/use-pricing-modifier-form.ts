import { useMemo, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { pricingApi } from '@/api'
import {
  isoToLocalInput,
  localInputToIso,
} from '@gateway/console-ui/lib/datetime'
import {
  type ModifierKind,
  type ModifierLayer,
  type StackingPolicy,
  type TimeWindow,
} from '@gateway/kernel'
import { toast } from 'sonner'
import { type AdminModel } from '@/api/catalog'
import { type PriceVersionView, type PricingModifierView } from '@/api/pricing'
import { describeError } from '@/lib/api-error'
import {
  formatRationalDisplay,
  parsePositiveRationalInput,
  splitTimeWindow,
} from '@/lib/pricing'
import { MODIFIER_ANY_VALUE } from './pricing-modifier-match-fields'
import {
  buildModifierMatchPayload,
  buildModifierPresetPatch,
  isModifierRateCardCompatible,
  type ModifierMatchFieldsState,
  type ModifierPresetId,
} from './pricing-modifier-presets'

export function usePricingModifierForm({
  modifier,
  models,
  priceVersions,
  onClose,
}: {
  modifier: PricingModifierView | null
  models: readonly AdminModel[]
  priceVersions: readonly PriceVersionView[]
  onClose: () => void
}) {
  const isEdit = Boolean(modifier)
  const queryClient = useQueryClient()

  const [activePreset, setActivePreset] = useState<ModifierPresetId | null>(
    null
  )
  const [name, setName] = useState(modifier?.name ?? '')
  const [layer, setLayer] = useState<ModifierLayer>(
    modifier?.layer ?? 'PRODUCT'
  )
  const [kind, setKind] = useState<ModifierKind>(modifier?.kind ?? 'MULTIPLIER')
  const [stacking, setStacking] = useState<StackingPolicy>(
    modifier?.stacking ?? 'MULTIPLY'
  )
  const [priority, setPriority] = useState(String(modifier?.priority ?? 10))
  const [enabled, setEnabled] = useState(modifier?.enabled ?? true)

  const [multiplierInput, setMultiplierInput] = useState(() => {
    if (modifier?.multiplier_numerator && modifier?.multiplier_denominator) {
      return formatRationalDisplay(
        modifier.multiplier_numerator,
        modifier.multiplier_denominator
      ).exact
    }
    return '0.5'
  })
  const [rateCardId, setRateCardId] = useState(
    modifier?.rate_card_price_version_id ?? ''
  )

  const [timeWindows, setTimeWindows] = useState<TimeWindow[]>(
    modifier?.time_windows ?? []
  )
  const [tz, setTz] = useState('Asia/Shanghai')
  const [startTime, setStartTime] = useState('00:30')
  const [endTime, setEndTime] = useState('08:30')
  const [selectedDays, setSelectedDays] = useState<number[]>([])
  const [windowError, setWindowError] = useState<string | null>(null)

  const [matchFields, setMatchFields] = useState<ModifierMatchFieldsState>({
    matchSide: modifier?.match.side ?? MODIFIER_ANY_VALUE,
    matchCurrency: modifier?.match.currency ?? MODIFIER_ANY_VALUE,
    matchModel: modifier?.match.model ?? MODIFIER_ANY_VALUE,
    matchOperation: modifier?.match.operation ?? MODIFIER_ANY_VALUE,
    matchExecMode: modifier?.match.execution_mode ?? MODIFIER_ANY_VALUE,
    matchOrgId:
      modifier?.match.organization_id ??
      modifier?.match.billing_account_id ??
      MODIFIER_ANY_VALUE,
    matchChannelId: modifier?.match.channel_id ?? MODIFIER_ANY_VALUE,
    matchCustomerGroup: modifier?.match.customer_group_id ?? '',
  })
  const [effectiveFrom, setEffectiveFrom] = useState(() =>
    isoToLocalInput(modifier?.effective_from ?? undefined)
  )
  const [effectiveTo, setEffectiveTo] = useState(() =>
    isoToLocalInput(modifier?.effective_to ?? undefined)
  )
  const [error, setError] = useState<string | null>(null)

  const multiplierPreview = useMemo(() => {
    try {
      const r = parsePositiveRationalInput(multiplierInput)
      return {
        r,
        display: formatRationalDisplay(r.numerator, r.denominator),
      }
    } catch {
      return null
    }
  }, [multiplierInput])

  const pendingSplitPreview = useMemo(() => {
    try {
      return splitTimeWindow({
        timezone: tz,
        startTime,
        endTime,
        daysOfWeek: selectedDays,
      })
    } catch {
      return null
    }
  }, [tz, startTime, endTime, selectedDays])

  const modelPublicIdById = useMemo(
    () => new Map(models.map((item) => [item.id, item.public_id])),
    [models]
  )

  const filteredRateCards = useMemo(
    () =>
      priceVersions.filter((pv) =>
        isModifierRateCardCompatible(pv, matchFields, modelPublicIdById)
      ),
    [priceVersions, matchFields, modelPublicIdById]
  )

  const selectedRateCardId = useMemo(
    () =>
      filteredRateCards.some((pv) => pv.id === rateCardId) ? rateCardId : '',
    [filteredRateCards, rateCardId]
  )

  function handleMatchFieldChange(
    field: keyof ModifierMatchFieldsState,
    value: string
  ) {
    const nextFields: ModifierMatchFieldsState = {
      ...matchFields,
      [field]: value,
    }
    setMatchFields(nextFields)
    if (
      rateCardId &&
      (field === 'matchSide' ||
        field === 'matchModel' ||
        field === 'matchOperation')
    ) {
      const stillCompatible = priceVersions.some(
        (pv) =>
          pv.id === rateCardId &&
          isModifierRateCardCompatible(pv, nextFields, modelPublicIdById)
      )
      if (!stillCompatible) {
        setRateCardId('')
      }
    }
  }

  function applyPreset(preset: ModifierPresetId) {
    setActivePreset(preset)
    setError(null)
    setWindowError(null)
    if (!isEdit) {
      setLayer('PRODUCT')
      setKind('MULTIPLIER')
    }
    setStacking('MULTIPLY')
    const patch = buildModifierPresetPatch(preset)
    setName(patch.name)
    setMultiplierInput(patch.multiplierInput)
    if (patch.tz) setTz(patch.tz)
    if (patch.startTime) setStartTime(patch.startTime)
    if (patch.endTime) setEndTime(patch.endTime)
    if (patch.selectedDays) setSelectedDays(patch.selectedDays)
    setTimeWindows(patch.timeWindows)
    setMatchFields((prev) => ({ ...prev, matchExecMode: patch.matchExecMode }))
  }

  function handleAddTimeWindow() {
    setWindowError(null)
    try {
      const segments = splitTimeWindow({
        timezone: tz,
        startTime,
        endTime,
        daysOfWeek: selectedDays,
      })
      setTimeWindows((prev) => [...prev, ...segments])
    } catch (err) {
      setWindowError(err instanceof Error ? err.message : '时间窗格式无效')
    }
  }

  const mutation = useMutation({
    mutationFn: () => {
      const trimmedName = name.trim()
      if (!trimmedName) throw new Error('请填写调价规则名称')
      const prio = Number(priority)
      if (!Number.isInteger(prio) || prio < -100_000 || prio > 100_000) {
        throw new Error('优先级须为 -100,000 至 100,000 的整数')
      }

      const match = buildModifierMatchPayload(matchFields, modifier?.match)

      const effFromIso = effectiveFrom
        ? localInputToIso(effectiveFrom, modifier?.effective_from)
        : null
      const effToIso = effectiveTo
        ? localInputToIso(effectiveTo, modifier?.effective_to)
        : null
      if (effectiveFrom && !effFromIso) throw new Error('生效开始时间格式无效')
      if (effectiveTo && !effToIso) throw new Error('生效结束时间格式无效')

      let multNum: string | null = null
      let multDen: string | null = null
      let cardId: string | null = null
      if (kind === 'MULTIPLIER') {
        const parsed = parsePositiveRationalInput(multiplierInput)
        multNum = parsed.numerator
        multDen = parsed.denominator
      } else {
        if (!selectedRateCardId) throw new Error('请选择切换的目标价卡版本')
        if (stacking === 'BEST_FOR_CUSTOMER') {
          throw new Error(
            '切换价卡（EXACT_RATE_CARD）不支持 BEST_FOR_CUSTOMER 叠加策略'
          )
        }
        cardId = selectedRateCardId
      }

      if (modifier) {
        return pricingApi.updateModifier(modifier.id, {
          name: trimmedName,
          priority: prio,
          enabled,
          stacking,
          effective_from: effFromIso ?? null,
          effective_to: effToIso ?? null,
          time_windows: timeWindows,
          match,
          ...(kind === 'MULTIPLIER'
            ? {
                multiplier_numerator: multNum,
                multiplier_denominator: multDen,
              }
            : { rate_card_price_version_id: cardId }),
        })
      }

      return pricingApi.createModifier({
        name: trimmedName,
        layer,
        kind,
        stacking,
        priority: prio,
        enabled,
        effective_from: effFromIso ?? null,
        effective_to: effToIso ?? null,
        time_windows: timeWindows,
        match,
        ...(kind === 'MULTIPLIER'
          ? {
              multiplier_numerator: multNum,
              multiplier_denominator: multDen,
            }
          : { rate_card_price_version_id: cardId }),
      })
    },
    onSuccess: (result) => {
      const savedEnabled = result.data.modifier?.enabled ?? enabled
      toast.success(
        isEdit
          ? '调价规则已更新'
          : savedEnabled
            ? '调价规则已创建并生效'
            : '调价规则已创建（未启用）'
      )
      void queryClient.invalidateQueries({
        queryKey: ['admin-pricing-modifiers'],
      })
      onClose()
    },
    onError: (err) => setError(describeError(err).message),
  })

  return {
    isEdit,
    activePreset,
    name,
    setName,
    layer,
    setLayer,
    kind,
    setKind: (next: ModifierKind) => {
      setKind(next)
      if (next === 'EXACT_RATE_CARD' && stacking === 'BEST_FOR_CUSTOMER') {
        setStacking('EXCLUSIVE')
      }
    },
    stacking,
    setStacking,
    priority,
    setPriority,
    enabled,
    setEnabled,
    multiplierInput,
    setMultiplierInput,
    multiplierPreview,
    filteredRateCards,
    selectedRateCardId,
    setRateCardId,
    timeWindows,
    tz,
    setTz,
    startTime,
    setStartTime,
    endTime,
    setEndTime,
    selectedDays,
    pendingSplitPreview,
    windowError,
    matchFields,
    effectiveFrom,
    setEffectiveFrom,
    effectiveTo,
    setEffectiveTo,
    error,
    isPending: mutation.isPending,
    applyPreset,
    handleAddTimeWindow,
    handleMatchFieldChange,
    handleToggleWeekday: (day: number) =>
      setSelectedDays((prev) =>
        prev.includes(day)
          ? prev.filter((item) => item !== day)
          : [...prev, day].sort((a, b) => a - b)
      ),
    handleRemoveTimeWindow: (idx: number) =>
      setTimeWindows((prev) => prev.filter((_, i) => i !== idx)),
    handleSubmit: (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      setError(null)
      mutation.mutate()
    },
  }
}
