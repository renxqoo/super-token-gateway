import { useMemo, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { pricingApi } from '@/api'
import {
  type ExecutionMode,
  type ModifierKind,
  type ModifierLayer,
  type PricingSide,
  type StackingPolicy,
  type TimeWindow,
} from '@gateway/kernel'
import { Sparkles } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminModel } from '@/api/catalog'
import { type Channel } from '@/api/channels'
import { type AdminOrg } from '@/api/ops'
import {
  type PriceVersionView,
  type PricingModifierMatch,
  type PricingModifierView,
  type PricingOperation,
} from '@/api/pricing'
import { describeError } from '@/lib/api-error'
import { isoToLocalInput, localInputToIso } from '@/lib/datetime'
import {
  formatRationalDisplay,
  parsePositiveRationalInput,
  splitTimeWindow,
} from '@/lib/pricing'
import { useCurrencies } from '@/hooks/use-currencies'
import { Alert, AlertDescription } from '@/components/ui/alert'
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import {
  MODIFIER_ANY_VALUE,
  ModifierMatchScopeSection,
  ModifierTimeWindowSection,
} from './pricing-modifier-match-fields'

type ModifierMatchFieldsState = {
  matchSide: string
  matchCurrency: string
  matchModel: string
  matchOperation: string
  matchExecMode: string
  matchOrgId: string
  matchChannelId: string
  matchCustomerGroup: string
}

function isModifierRateCardCompatible(
  pv: PriceVersionView,
  match: Pick<
    ModifierMatchFieldsState,
    'matchSide' | 'matchModel' | 'matchOperation'
  >,
  modelPublicIdById: ReadonlyMap<string, string>
): boolean {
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

export function PricingModifierDialog({
  open,
  onClose,
  modifier,
  models,
  orgs,
  channels,
  priceVersions,
}: {
  open: boolean
  onClose: () => void
  modifier: PricingModifierView | null
  models: readonly AdminModel[]
  orgs: readonly AdminOrg[]
  channels: readonly Channel[]
  priceVersions: readonly PriceVersionView[]
}) {
  const isEdit = Boolean(modifier)
  const queryClient = useQueryClient()
  const { currencies } = useCurrencies()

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

  function applyPreset(preset: 'deepseek' | 'night' | 'batch') {
    setError(null)
    setWindowError(null)
    if (!isEdit) {
      setLayer('PRODUCT')
      setKind('MULTIPLIER')
    }
    setStacking('MULTIPLY')
    if (preset === 'deepseek') {
      setName('DeepSeek 闲时五折（北京时间 00:30–08:30）')
      setMultiplierInput('0.5')
      setTz('Asia/Shanghai')
      setStartTime('00:30')
      setEndTime('08:30')
      setSelectedDays([])
      setTimeWindows(
        splitTimeWindow({
          timezone: 'Asia/Shanghai',
          startTime: '00:30',
          endTime: '08:30',
        })
      )
      setMatchFields((prev) => ({ ...prev, matchExecMode: MODIFIER_ANY_VALUE }))
    } else if (preset === 'night') {
      setName('夜间八折（22:00–06:00）')
      setMultiplierInput('0.8')
      setTz('Asia/Shanghai')
      setStartTime('22:00')
      setEndTime('06:00')
      setSelectedDays([])
      setTimeWindows(
        splitTimeWindow({
          timezone: 'Asia/Shanghai',
          startTime: '22:00',
          endTime: '06:00',
        })
      )
      setMatchFields((prev) => ({ ...prev, matchExecMode: MODIFIER_ANY_VALUE }))
    } else {
      setName('Batch 批量五折')
      setMultiplierInput('0.5')
      setTimeWindows([])
      setMatchFields((prev) => ({ ...prev, matchExecMode: 'BATCH' }))
    }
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

      const match: PricingModifierMatch = {}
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

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='max-h-[92vh] overflow-y-auto sm:max-w-3xl'>
        <DialogHeader>
          <DialogTitle>
            {isEdit ? `编辑调价规则：${modifier?.name}` : '新建峰谷与调价规则'}
          </DialogTitle>
          <DialogDescription>
            支持峰谷时段自动跨午夜拆分、Batch
            折扣、渠道/组织定向调价与指定低谷价卡切换。
          </DialogDescription>
        </DialogHeader>

        <form
          onSubmit={(event) => {
            event.preventDefault()
            setError(null)
            mutation.mutate()
          }}
          className='space-y-4'
        >
          {error && (
            <Alert variant='destructive'>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          <div className='space-y-2 rounded-md border bg-muted/30 p-3'>
            <p className='flex items-center gap-1.5 text-xs font-semibold'>
              <Sparkles className='size-3.5 text-primary' /> 快捷预设模板
            </p>
            <div className='flex flex-wrap gap-2'>
              <Button
                type='button'
                size='sm'
                variant='outline'
                onClick={() => applyPreset('deepseek')}
              >
                DeepSeek 闲时五折（北京时间 00:30–08:30）
              </Button>
              <Button
                type='button'
                size='sm'
                variant='outline'
                onClick={() => applyPreset('night')}
              >
                夜间八折（22:00–06:00）
              </Button>
              <Button
                type='button'
                size='sm'
                variant='outline'
                onClick={() => applyPreset('batch')}
              >
                Batch 批量五折
              </Button>
            </div>
          </div>

          <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-4'>
            <div className='grid gap-1.5 sm:col-span-2'>
              <Label htmlFor='pm-name'>规则名称</Label>
              <Input
                id='pm-name'
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder='例如 DeepSeek 闲时五折'
                required
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='pm-layer'>规则层级</Label>
              <Select
                value={layer}
                disabled={isEdit}
                onValueChange={(v) => setLayer(v as ModifierLayer)}
              >
                <SelectTrigger id='pm-layer'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value='PRODUCT'>产品层 (PRODUCT)</SelectItem>
                  <SelectItem value='COMMERCIAL'>
                    商业层 (COMMERCIAL)
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='pm-priority'>优先级（越小越优先）</Label>
              <Input
                id='pm-priority'
                type='number'
                value={priority}
                onChange={(e) => setPriority(e.target.value)}
                required
              />
            </div>
          </div>

          <div className='grid gap-3 sm:grid-cols-3'>
            <div className='grid gap-1.5'>
              <Label htmlFor='pm-kind'>调价方式</Label>
              <Select
                value={kind}
                disabled={isEdit}
                onValueChange={(v) => {
                  const next = v as ModifierKind
                  setKind(next)
                  if (
                    next === 'EXACT_RATE_CARD' &&
                    stacking === 'BEST_FOR_CUSTOMER'
                  ) {
                    setStacking('EXCLUSIVE')
                  }
                }}
              >
                <SelectTrigger id='pm-kind'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value='MULTIPLIER'>
                    折扣倍率 (MULTIPLIER)
                  </SelectItem>
                  <SelectItem value='EXACT_RATE_CARD'>
                    切换指定价卡 (EXACT_RATE_CARD)
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='pm-stacking'>叠加策略</Label>
              <Select
                value={stacking}
                onValueChange={(v) => setStacking(v as StackingPolicy)}
              >
                <SelectTrigger id='pm-stacking'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value='MULTIPLY'>累乘叠加 (MULTIPLY)</SelectItem>
                  <SelectItem
                    value='BEST_FOR_CUSTOMER'
                    disabled={kind === 'EXACT_RATE_CARD'}
                  >
                    客户最优惠 (BEST_FOR_CUSTOMER)
                  </SelectItem>
                  <SelectItem value='EXCLUSIVE'>
                    独占生效 (EXCLUSIVE)
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className='flex items-end'>
              <div className='flex w-full items-center justify-between rounded-md border px-3 py-2'>
                <Label htmlFor='pm-enabled'>立即启用</Label>
                <Switch
                  id='pm-enabled'
                  checked={enabled}
                  onCheckedChange={setEnabled}
                />
              </div>
            </div>
          </div>

          {kind === 'MULTIPLIER' ? (
            <div className='grid gap-1.5'>
              <Label htmlFor='pm-mult'>
                倍率（支持小数如 0.5 / 0.8，或精确分数如 1/2 / 4/5）
              </Label>
              <Input
                id='pm-mult'
                value={multiplierInput}
                onChange={(e) => setMultiplierInput(e.target.value)}
                placeholder='0.5'
                className='font-mono sm:w-64'
                required
              />
              {multiplierPreview ? (
                <p className='text-xs text-muted-foreground'>
                  精确分数：{multiplierPreview.r.numerator} /{' '}
                  {multiplierPreview.r.denominator}（折合{' '}
                  {(
                    (Number(multiplierPreview.r.numerator) /
                      Number(multiplierPreview.r.denominator)) *
                    100
                  ).toFixed(1)}
                  %）
                </p>
              ) : (
                <p className='text-xs text-destructive'>
                  请输入大于 0 的小数或分数
                </p>
              )}
            </div>
          ) : (
            <div className='grid gap-1.5'>
              <Label htmlFor='pm-rate-card'>
                目标价卡版本（rate_card_price_version_id）
              </Label>
              <Select value={selectedRateCardId} onValueChange={setRateCardId}>
                <SelectTrigger id='pm-rate-card'>
                  <SelectValue placeholder='选择要切换的目标价卡' />
                </SelectTrigger>
                <SelectContent>
                  {filteredRateCards.map((pv) => {
                    const model = models.find((m) => m.id === pv.model_id)
                    return (
                      <SelectItem key={pv.id} value={pv.id}>
                        {model?.public_id ?? '*'} · {pv.operation} · {pv.side} ·{' '}
                        {pv.currency} · v{pv.version}
                      </SelectItem>
                    )
                  })}
                </SelectContent>
              </Select>
              {filteredRateCards.length === 0 && (
                <p className='text-xs text-muted-foreground'>
                  当前匹配范围暂无兼容价卡；指定模型或操作价卡需在下方匹配范围中选择对应模型与操作。
                </p>
              )}
            </div>
          )}

          <ModifierTimeWindowSection
            tz={tz}
            startTime={startTime}
            endTime={endTime}
            selectedDays={selectedDays}
            timeWindows={timeWindows}
            pendingSplitPreview={pendingSplitPreview}
            windowError={windowError}
            onTzChange={setTz}
            onStartTimeChange={setStartTime}
            onEndTimeChange={setEndTime}
            onToggleWeekday={(day) =>
              setSelectedDays((prev) =>
                prev.includes(day)
                  ? prev.filter((item) => item !== day)
                  : [...prev, day].sort((a, b) => a - b)
              )
            }
            onAddTimeWindow={handleAddTimeWindow}
            onRemoveTimeWindow={(idx) =>
              setTimeWindows((prev) => prev.filter((_, i) => i !== idx))
            }
          />

          <ModifierMatchScopeSection
            currencies={currencies}
            models={models}
            orgs={orgs}
            channels={channels}
            {...matchFields}
            onChange={handleMatchFieldChange}
          />

          <div className='grid gap-3 sm:grid-cols-2'>
            <div className='grid gap-1.5'>
              <Label htmlFor='pm-eff-from'>生效开始时间（可选）</Label>
              <Input
                id='pm-eff-from'
                type='datetime-local'
                value={effectiveFrom}
                onChange={(e) => setEffectiveFrom(e.target.value)}
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='pm-eff-to'>生效结束时间（可选）</Label>
              <Input
                id='pm-eff-to'
                type='datetime-local'
                value={effectiveTo}
                onChange={(e) => setEffectiveTo(e.target.value)}
              />
            </div>
          </div>

          <DialogFooter>
            <Button type='button' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button type='submit' disabled={mutation.isPending}>
              {mutation.isPending ? '保存中…' : '保存调价规则'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
