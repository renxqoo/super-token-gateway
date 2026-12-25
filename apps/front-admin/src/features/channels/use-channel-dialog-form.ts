import { useMemo, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { channelsApi } from '@/api'
import {
  atomsToDecimal,
  decimalToAtoms,
  formatBpsMultiplier,
  isValidCurrencyAmount,
} from '@gateway/console-ui/lib/money'
import { toast } from 'sonner'
import {
  type Channel,
  type ChannelSoftBudgetWindow,
  type CreateChannelInput,
  type ProviderPresetItem,
  type UpdateChannelInput,
} from '@/api/channels'
import { describeError } from '@/lib/api-error'
import { useCurrencies } from '@/hooks/use-currencies'

export function useChannelDialogForm({
  channel,
  presets,
  onClose,
}: {
  channel?: Channel | null
  presets: readonly ProviderPresetItem[]
  onClose: () => void
}) {
  const isEdit = Boolean(channel)
  const queryClient = useQueryClient()
  const { currencies, registry } = useCurrencies()

  const groupedPresets = useMemo(() => {
    const map = new Map<string, ProviderPresetItem[]>()
    for (const item of presets) {
      const list = map.get(item.category) ?? []
      list.push(item)
      map.set(item.category, list)
    }
    return [...map.entries()]
  }, [presets])

  const defaultPreset = presets[0]?.key ?? 'openai'
  const [name, setName] = useState(channel?.name ?? '')
  const [preset, setPreset] = useState(
    channel?.provider_preset ?? defaultPreset
  )
  const [baseUrl, setBaseUrl] = useState(
    channel?.base_url ??
      presets[0]?.default_base_url ??
      'https://api.openai.com'
  )
  const [zdr, setZdr] = useState(Boolean(channel?.routing_policy.zdr))
  const [region, setRegion] = useState(channel?.routing_policy.region ?? '')
  const [costMultiplierBps, setCostMultiplierBps] = useState(
    String(channel?.cost_multiplier_bps ?? 10_000)
  )
  const [softBudgetCurrency, setSoftBudgetCurrency] = useState(
    channel?.soft_budget_currency ?? 'USD'
  )
  const [softBudgetAmount, setSoftBudgetAmount] = useState(
    channel?.soft_budget_usd_atoms
      ? atomsToDecimal(
          channel.soft_budget_usd_atoms,
          channel.soft_budget_currency ?? 'USD',
          { registry }
        )
      : ''
  )
  const [softBudgetWindow, setSoftBudgetWindow] =
    useState<ChannelSoftBudgetWindow>(channel?.soft_budget_window ?? 'DAILY')
  const [priority, setPriority] = useState(String(channel?.priority ?? 100))
  const [weight, setWeight] = useState(String(channel?.weight ?? 100))
  const [enabled, setEnabled] = useState(channel?.enabled ?? true)
  const [clearAutoDisabled, setClearAutoDisabled] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const parsedBps = Number(costMultiplierBps)
  const multiplierPreview =
    costMultiplierBps.trim() !== '' &&
    Number.isFinite(parsedBps) &&
    parsedBps > 0
      ? `= ${formatBpsMultiplier(parsedBps)}`
      : '= —'

  const mutation = useMutation({
    mutationFn: async () => {
      const bps = Number(costMultiplierBps)
      const prio = Number(priority)
      const wt = Number(weight)
      if (!name.trim()) throw new Error('请填写渠道名称')
      if (!baseUrl.trim()) throw new Error('请填写 Base URL')
      if (!Number.isInteger(bps) || bps < 1 || bps > 1_000_000) {
        throw new Error('成本倍率（bps）必须为 1–1,000,000 整数')
      }
      if (!Number.isInteger(prio) || prio < 0 || prio > 100_000) {
        throw new Error('优先级必须为 0–100,000 整数')
      }
      if (!Number.isInteger(wt) || wt < 0 || wt > 100_000) {
        throw new Error('权重必须为 0–100,000 整数')
      }
      let softBudgetAtoms: string | null = null
      let budgetWindow: ChannelSoftBudgetWindow | null = null
      if (softBudgetAmount.trim()) {
        if (
          !isValidCurrencyAmount(softBudgetAmount, softBudgetCurrency, {
            registry,
          })
        ) {
          throw new Error(`软预算限额格式无效（正数 ${softBudgetCurrency}）`)
        }
        softBudgetAtoms = decimalToAtoms(softBudgetAmount, softBudgetCurrency, {
          registry,
        })
        budgetWindow = softBudgetWindow
      }
      const routingPolicy = {
        ...(channel?.routing_policy ?? {}),
        zdr,
        ...(region.trim() ? { region: region.trim() } : { region: undefined }),
      }
      if (!region.trim()) {
        delete routingPolicy.region
      }

      if (channel) {
        const body: UpdateChannelInput = {
          name: name.trim(),
          provider_preset: preset,
          base_url: baseUrl.trim(),
          routing_policy: routingPolicy,
          cost_multiplier_bps: bps,
          soft_budget_usd_atoms: softBudgetAtoms,
          soft_budget_currency: softBudgetCurrency,
          soft_budget_window: budgetWindow,
          priority: prio,
          weight: wt,
          enabled,
          ...(clearAutoDisabled ? { auto_disabled_reason: null } : {}),
        }
        return channelsApi.update(channel.id, body)
      }

      const body: CreateChannelInput = {
        name: name.trim(),
        provider_preset: preset,
        base_url: baseUrl.trim(),
        routing_policy: routingPolicy,
        cost_multiplier_bps: bps,
        soft_budget_usd_atoms: softBudgetAtoms,
        soft_budget_currency: softBudgetCurrency,
        soft_budget_window: budgetWindow,
        priority: prio,
        weight: wt,
        enabled,
      }
      return channelsApi.create(body)
    },
    onSuccess: () => {
      toast.success(isEdit ? '渠道已更新' : '渠道已创建')
      void queryClient.invalidateQueries({ queryKey: ['admin-channels'] })
      void queryClient.invalidateQueries({
        queryKey: ['admin-channel-health-summary'],
      })
      void queryClient.invalidateQueries({ queryKey: ['admin-action-items'] })
      void queryClient.invalidateQueries({ queryKey: ['admin-routes'] })
      onClose()
    },
    onError: (err) => {
      setError(describeError(err).message)
    },
  })

  function handlePresetChange(nextKey: string) {
    setPreset(nextKey)
    if (!isEdit) {
      const matched = presets.find((item) => item.key === nextKey)
      if (matched) {
        setBaseUrl(matched.default_base_url)
        if (!name.trim()) setName(`${matched.display_name} Channel`)
      }
    }
  }

  return {
    isEdit,
    currencies,
    groupedPresets,
    name,
    setName,
    preset,
    handlePresetChange,
    baseUrl,
    setBaseUrl,
    zdr,
    setZdr,
    region,
    setRegion,
    costMultiplierBps,
    setCostMultiplierBps,
    multiplierPreview,
    softBudgetCurrency,
    setSoftBudgetCurrency,
    softBudgetAmount,
    setSoftBudgetAmount,
    softBudgetWindow,
    setSoftBudgetWindow,
    priority,
    setPriority,
    weight,
    setWeight,
    enabled,
    setEnabled,
    clearAutoDisabled,
    setClearAutoDisabled,
    error,
    isPending: mutation.isPending,
    handleSubmit: (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      setError(null)
      mutation.mutate()
    },
  }
}
