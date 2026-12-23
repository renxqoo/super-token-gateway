import { useMemo, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { channelsApi } from '@/api'
import { toast } from 'sonner'
import {
  type Channel,
  type ChannelSoftBudgetWindow,
  type CreateChannelInput,
  type ProviderPresetItem,
  type UpdateChannelInput,
} from '@/api/channels'
import { describeError } from '@/lib/api-error'
import {
  atomsToDecimal,
  decimalToAtoms,
  formatBpsMultiplier,
  formatCurrencyOptionLabel,
  isValidCurrencyAmount,
} from '@/lib/money'
import { PROVIDER_CATEGORY_LABELS } from '@/lib/provider-presets'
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
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'

type ChannelDialogProps = {
  open: boolean
  onClose: () => void
  channel?: Channel | null
  presets: readonly ProviderPresetItem[]
}

export function ChannelDialog({
  open,
  onClose,
  channel,
  presets,
}: ChannelDialogProps) {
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

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='max-h-[90vh] overflow-y-auto sm:max-w-xl'>
        <DialogHeader>
          <DialogTitle>{isEdit ? '编辑渠道' : '新建渠道'}</DialogTitle>
          <DialogDescription>
            选择内置供应商预设并配置路由策略、成本倍率及软预算。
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

          <div className='grid gap-4 sm:grid-cols-2'>
            <div className='grid gap-1.5'>
              <Label htmlFor='ch-name'>渠道名称</Label>
              <Input
                id='ch-name'
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder='OpenAI US-East'
                required
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='ch-preset'>供应商预设</Label>
              <Select value={preset} onValueChange={handlePresetChange}>
                <SelectTrigger id='ch-preset'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {groupedPresets.map(([category, items]) => (
                    <SelectGroup key={category}>
                      <SelectLabel>
                        {PROVIDER_CATEGORY_LABELS[
                          category as keyof typeof PROVIDER_CATEGORY_LABELS
                        ] ?? category}
                      </SelectLabel>
                      {items.map((item) => (
                        <SelectItem key={item.key} value={item.key}>
                          {item.display_name} ({item.key})
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className='grid gap-1.5'>
            <Label htmlFor='ch-base-url'>Base URL</Label>
            <Input
              id='ch-base-url'
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
              placeholder='https://api.openai.com'
              required
            />
          </div>

          <div className='grid gap-4 sm:grid-cols-2'>
            <div className='grid gap-1.5'>
              <Label htmlFor='ch-region'>
                路由区域（routing_policy.region）
              </Label>
              <Input
                id='ch-region'
                value={region}
                onChange={(event) => setRegion(event.target.value)}
                placeholder='us / eu / cn（可选）'
              />
            </div>
            <div className='flex items-center justify-between rounded-md border px-3 py-2'>
              <div>
                <Label htmlFor='ch-zdr'>零数据留存（ZDR）</Label>
                <p className='text-xs text-muted-foreground'>
                  routing_policy.zdr
                </p>
              </div>
              <Switch id='ch-zdr' checked={zdr} onCheckedChange={setZdr} />
            </div>
          </div>

          <div className='grid gap-4 sm:grid-cols-3'>
            <div className='grid gap-1.5'>
              <Label htmlFor='ch-bps'>
                成本倍率 bps（
                {Number.isFinite(Number(costMultiplierBps))
                  ? formatBpsMultiplier(Number(costMultiplierBps))
                  : '—'}
                ）
              </Label>
              <Input
                id='ch-bps'
                type='number'
                value={costMultiplierBps}
                onChange={(event) => setCostMultiplierBps(event.target.value)}
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='ch-priority'>优先级</Label>
              <Input
                id='ch-priority'
                type='number'
                value={priority}
                onChange={(event) => setPriority(event.target.value)}
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='ch-weight'>权重</Label>
              <Input
                id='ch-weight'
                type='number'
                value={weight}
                onChange={(event) => setWeight(event.target.value)}
              />
            </div>
          </div>

          <div className='grid gap-4 sm:grid-cols-3'>
            <div className='grid min-w-0 gap-1.5'>
              <Label htmlFor='ch-budget-currency'>软预算币种</Label>
              <Select
                value={softBudgetCurrency}
                onValueChange={setSoftBudgetCurrency}
              >
                <SelectTrigger id='ch-budget-currency' className='w-full'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {currencies.map((item) => (
                    <SelectItem key={item.code} value={item.code}>
                      {formatCurrencyOptionLabel(item)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className='grid min-w-0 gap-1.5'>
              <Label htmlFor='ch-budget'>
                软预算限额（{softBudgetCurrency}）
              </Label>
              <Input
                id='ch-budget'
                value={softBudgetAmount}
                onChange={(event) => setSoftBudgetAmount(event.target.value)}
                placeholder='留空不限'
              />
            </div>
            <div className='grid min-w-0 gap-1.5'>
              <Label htmlFor='ch-budget-window'>软预算周期</Label>
              <Select
                value={softBudgetWindow}
                onValueChange={(value) =>
                  setSoftBudgetWindow(value as ChannelSoftBudgetWindow)
                }
              >
                <SelectTrigger id='ch-budget-window' className='w-full'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value='DAILY'>每日（DAILY）</SelectItem>
                  <SelectItem value='MONTHLY'>每月（MONTHLY）</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className='flex items-center justify-between rounded-md border px-3 py-2.5'>
            <Label htmlFor='ch-enabled'>启用渠道</Label>
            <Switch
              id='ch-enabled'
              checked={enabled}
              onCheckedChange={setEnabled}
            />
          </div>

          {channel?.auto_disabled_reason && (
            <div className='flex items-center justify-between rounded-md border border-amber-500/40 bg-amber-500/5 px-3 py-2.5'>
              <div className='space-y-0.5'>
                <Label htmlFor='ch-clear-reason'>清除自动停用标记</Label>
                <p className='text-xs text-muted-foreground'>
                  当前原因：{channel.auto_disabled_reason}
                </p>
              </div>
              <Switch
                id='ch-clear-reason'
                checked={clearAutoDisabled}
                onCheckedChange={setClearAutoDisabled}
              />
            </div>
          )}

          <DialogFooter>
            <Button type='button' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button type='submit' disabled={mutation.isPending}>
              {mutation.isPending
                ? '保存中…'
                : isEdit
                  ? '保存渠道'
                  : '创建渠道'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
