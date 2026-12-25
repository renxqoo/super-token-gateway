import { formatCurrencyOptionLabel } from '@gateway/console-ui/lib/money'
import { cn } from '@gateway/console-ui/lib/utils'
import { Alert, AlertDescription } from '@gateway/console-ui/ui/alert'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@gateway/console-ui/ui/dialog'
import { Input } from '@gateway/console-ui/ui/input'
import { Label } from '@gateway/console-ui/ui/label'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { Switch } from '@gateway/console-ui/ui/switch'
import { AlertTriangle } from 'lucide-react'
import { type Channel, type ProviderPresetItem } from '@/api/channels'
import { PROVIDER_CATEGORY_LABELS } from '@/lib/provider-presets'
import { ProviderBadge } from '@/components/display/provider-badge'
import { useChannelDialogForm } from './use-channel-dialog-form'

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
  const form = useChannelDialogForm({ channel, presets, onClose })

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='flex max-h-[90svh] flex-col gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-[680px]'>
        <DialogHeader className='shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 py-4'>
          <div className='flex items-center gap-2.5'>
            <ProviderBadge provider={form.preset} size='md' />
            <DialogTitle>
              {form.isEdit ? `编辑渠道 · ${channel!.name}` : '新建渠道'}
            </DialogTitle>
          </div>
          <DialogDescription>
            调整上游端点、供应商预设、成本倍率、区域路由与软预算熔断阈值。
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={form.handleSubmit}
          className='flex min-h-0 flex-1 flex-col overflow-hidden'
        >
          <div className='flex-1 space-y-5 overflow-y-auto overscroll-contain px-6 py-5'>
            {form.error && (
              <Alert variant='destructive'>
                <AlertDescription>{form.error}</AlertDescription>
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
                  checked={form.clearAutoDisabled}
                  onCheckedChange={form.setClearAutoDisabled}
                />
              </div>
            )}

            <div className='grid gap-4 sm:grid-cols-2'>
              <div className='grid gap-1.5'>
                <Label htmlFor='ch-name'>渠道名称</Label>
                <Input
                  id='ch-name'
                  value={form.name}
                  onChange={(event) => form.setName(event.target.value)}
                  placeholder='OpenAI US Primary'
                  required
                />
              </div>
              <div className='grid gap-1.5'>
                <Label htmlFor='ch-preset'>供应商预设</Label>
                <Select
                  value={form.preset}
                  onValueChange={form.handlePresetChange}
                >
                  <SelectTrigger id='ch-preset' className='w-full'>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {form.groupedPresets.map(([category, items]) => (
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
                value={form.baseUrl}
                onChange={(event) => form.setBaseUrl(event.target.value)}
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
                  value={form.region}
                  onChange={(event) => form.setRegion(event.target.value)}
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
                  <Switch
                    id='ch-zdr'
                    checked={form.zdr}
                    onCheckedChange={form.setZdr}
                  />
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
                    value={form.costMultiplierBps}
                    onChange={(event) =>
                      form.setCostMultiplierBps(event.target.value)
                    }
                  />
                  <span className='font-mono-tabular pointer-events-none absolute right-2 rounded-md border border-[var(--brand-border)] bg-[var(--brand-soft)] px-2 py-0.5 text-[11.5px] font-semibold text-[var(--brand-on-soft)]'>
                    {form.multiplierPreview}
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
                      value={form.priority}
                      onChange={(event) => form.setPriority(event.target.value)}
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
                      value={form.weight}
                      onChange={(event) => form.setWeight(event.target.value)}
                    />
                  </div>
                </div>
              </div>
            </div>

            <div className='grid gap-3 sm:grid-cols-3'>
              <div className='grid min-w-0 gap-1.5'>
                <Label htmlFor='ch-budget-currency'>软预算币种</Label>
                <Select
                  value={form.softBudgetCurrency}
                  onValueChange={form.setSoftBudgetCurrency}
                >
                  <SelectTrigger id='ch-budget-currency' className='w-full'>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {form.currencies.map((item) => (
                      <SelectItem key={item.code} value={item.code}>
                        {formatCurrencyOptionLabel(item)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className='grid min-w-0 gap-1.5'>
                <Label htmlFor='ch-budget'>
                  软预算限额（{form.softBudgetCurrency}）
                </Label>
                <Input
                  id='ch-budget'
                  className='font-mono-tabular'
                  value={form.softBudgetAmount}
                  onChange={(event) =>
                    form.setSoftBudgetAmount(event.target.value)
                  }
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
                      aria-pressed={form.softBudgetWindow === item.value}
                      onClick={() => form.setSoftBudgetWindow(item.value)}
                      className={cn(
                        'h-full flex-1 rounded-md text-[12px] transition-colors',
                        form.softBudgetWindow === item.value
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
                checked={form.enabled}
                onCheckedChange={form.setEnabled}
              />
            </div>
          </div>

          <DialogFooter className='shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-6 py-3.5'>
            <Button type='button' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button type='submit' disabled={form.isPending}>
              {form.isPending
                ? '保存中…'
                : form.isEdit
                  ? '保存渠道配置'
                  : '创建渠道'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
