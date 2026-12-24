import { useMemo, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { channelsApi } from '@/api'
import { AlertTriangle } from 'lucide-react'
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
import { cn } from '@/lib/utils'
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
import { ProviderBadge } from '@/components/display/provider-badge'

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
      <DialogContent className='flex max-h-[90svh] flex-col gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-[680px]'>
        <DialogHeader className='shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 py-4'>
          <div className='flex items-center gap-2.5'>
            <ProviderBadge provider={preset} size='md' />
            <DialogTitle>
              {isEdit ? `编辑渠道 · ${channel!.name}` : '新建渠道'}
            </DialogTitle>
          </div>
          <DialogDescription>
            调整上游端点、供应商预设、成本倍率、区域路由与软预算熔断阈值。
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            setError(null)
            mutation.mutate()
          }}
          className='flex min-h-0 flex-1 flex-col overflow-hidden'
        >
          <div className='flex-1 space-y-5 overflow-y-auto overscroll-contain px-6 py-5'>
            {error && (
              <Alert variant='destructive'>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}

            {channel?.auto_disabled_reason && (
              <div className='flex items-center justify-between gap-4 rounded-xl border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-4 py-3'>
                <div className='flex items-start gap-2.5'>
                  <AlertTriangle
                    aria-hidden='true'
                    className='mt-0.5 size-4 shrink-0 text-[var(--status-warning)]'
                  />
                  <div className='space-y-0.5'>
                    <Label
                      htmlFor='ch-clear-reason'
                      className='text-[13px] font-semibold text-[var(--status-warning)]'
                    >
                      清除自动停用标记
                    </Label>
                    <p className='font-mono-tabular text-[12px] text-[var(--status-warning)]/90'>
                      当前自动停用原因：{channel.auto_disabled_reason}
                    </p>
                  </div>
                </div>
                <Switch
                  id='ch-clear-reason'
                  checked={clearAutoDisabled}
                  onCheckedChange={setClearAutoDisabled}
                />
              </div>
            )}

            <div className='grid gap-4 sm:grid-cols-2'>
              <div className='grid gap-1.5'>
                <Label htmlFor='ch-name'>渠道名称</Label>
                <Input
                  id='ch-name'
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder='OpenAI US Primary'
                  required
                />
              </div>
              <div className='grid gap-1.5'>
                <Label htmlFor='ch-preset'>供应商预设</Label>
                <Select value={preset} onValueChange={handlePresetChange}>
                  <SelectTrigger id='ch-preset' className='w-full'>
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
              <Label htmlFor='ch-base-url'>上游 Base URL</Label>
              <Input
                id='ch-base-url'
                className='font-mono-tabular'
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
                  className='font-mono-tabular'
                  value={region}
                  onChange={(event) => setRegion(event.target.value)}
                  placeholder='us-east / eu-central / cn（可选）'
                />
              </div>
              <div className='flex items-end'>
                <div className='flex h-9 w-full items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3'>
                  <Label
                    htmlFor='ch-zdr'
                    className='cursor-pointer text-[13px] font-medium text-[var(--text-primary)]'
                  >
                    零数据留存 (ZDR)
                  </Label>
                  <Switch id='ch-zdr' checked={zdr} onCheckedChange={setZdr} />
                </div>
              </div>
            </div>

            <div className='grid gap-4 sm:grid-cols-2'>
              <div className='grid gap-1.5'>
                <Label htmlFor='ch-bps'>成本倍率 (bps)</Label>
                <div className='relative flex items-center'>
                  <Input
                    id='ch-bps'
                    type='number'
                    className='font-mono-tabular pr-20'
                    value={costMultiplierBps}
                    onChange={(event) =>
                      setCostMultiplierBps(event.target.value)
                    }
                  />
                  <span className='font-mono-tabular pointer-events-none absolute right-2 rounded-md border border-[var(--brand-border)] bg-[var(--brand-soft)] px-2 py-0.5 text-[11.5px] font-semibold text-[var(--brand-on-soft)]'>
                    {multiplierPreview}
                  </span>
                </div>
              </div>
              <div className='grid gap-1.5'>
                <span className='text-[13px] leading-none font-medium text-[var(--text-primary)]'>
                  优先级 / 权重
                </span>
                <div className='grid grid-cols-2 gap-2.5'>
                  <div className='relative flex items-center'>
                    <Label
                      htmlFor='ch-priority'
                      className='font-mono-tabular pointer-events-none absolute left-3 text-[11.5px] text-[var(--text-muted)]'
                    >
                      P
                    </Label>
                    <Input
                      id='ch-priority'
                      type='number'
                      aria-label='优先级'
                      className='font-mono-tabular pl-7'
                      value={priority}
                      onChange={(event) => setPriority(event.target.value)}
                    />
                  </div>
                  <div className='relative flex items-center'>
                    <Label
                      htmlFor='ch-weight'
                      className='font-mono-tabular pointer-events-none absolute left-3 text-[11.5px] text-[var(--text-muted)]'
                    >
                      W
                    </Label>
                    <Input
                      id='ch-weight'
                      type='number'
                      aria-label='权重'
                      className='font-mono-tabular pl-8'
                      value={weight}
                      onChange={(event) => setWeight(event.target.value)}
                    />
                  </div>
                </div>
              </div>
            </div>

            <div className='grid gap-3 sm:grid-cols-3'>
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
                  className='font-mono-tabular'
                  value={softBudgetAmount}
                  onChange={(event) => setSoftBudgetAmount(event.target.value)}
                  placeholder='留空不限'
                />
              </div>
              <div className='grid min-w-0 gap-1.5'>
                <span className='text-[13px] leading-none font-medium text-[var(--text-primary)]'>
                  统计周期
                </span>
                <div
                  role='group'
                  aria-label='软预算周期'
                  className='flex h-9 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-1'
                >
                  {(
                    [
                      { value: 'DAILY', label: '每日' },
                      { value: 'MONTHLY', label: '每月' },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.value}
                      type='button'
                      aria-pressed={softBudgetWindow === item.value}
                      onClick={() => setSoftBudgetWindow(item.value)}
                      className={cn(
                        'h-full flex-1 rounded-md text-[12px] transition-colors',
                        softBudgetWindow === item.value
                          ? 'border border-[var(--brand-border)] bg-[var(--brand-soft)] font-semibold text-[var(--brand-on-soft)] shadow-2xs'
                          : 'font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      )}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className='flex items-center justify-between gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-4 py-3'>
              <div>
                <Label
                  htmlFor='ch-enabled'
                  className='cursor-pointer text-[13px] font-semibold text-[var(--text-primary)]'
                >
                  启用渠道
                </Label>
                <p className='mt-0.5 text-[12px] text-[var(--text-muted)]'>
                  关闭后该渠道不参与新请求的路由调度，已在进行中的请求不受影响。
                </p>
              </div>
              <Switch
                id='ch-enabled'
                checked={enabled}
                onCheckedChange={setEnabled}
              />
            </div>
          </div>

          <DialogFooter className='shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-6 py-3.5'>
            <Button type='button' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button type='submit' disabled={mutation.isPending}>
              {mutation.isPending
                ? '保存中…'
                : isEdit
                  ? '保存渠道配置'
                  : '创建渠道'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
