import { DetailSheet } from '@gateway/console-ui/display/detail-sheet'
import { cn } from '@gateway/console-ui/lib/utils'
import { Alert, AlertDescription } from '@gateway/console-ui/ui/alert'
import { Button } from '@gateway/console-ui/ui/button'
import { Input } from '@gateway/console-ui/ui/input'
import { Label } from '@gateway/console-ui/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { Switch } from '@gateway/console-ui/ui/switch'
import {
  type ModifierKind,
  type ModifierLayer,
  type StackingPolicy,
} from '@gateway/kernel'
import { Sparkles } from 'lucide-react'
import { type AdminModel } from '@/api/catalog'
import { type Channel } from '@/api/channels'
import { type AdminOrg } from '@/api/ops'
import { type PriceVersionView, type PricingModifierView } from '@/api/pricing'
import { useCurrencies } from '@/hooks/use-currencies'
import {
  ModifierMatchScopeSection,
  ModifierTimeWindowSection,
} from './pricing-modifier-match-fields'
import { MODIFIER_PRESETS } from './pricing-modifier-presets'
import { usePricingModifierForm } from './use-pricing-modifier-form'

const MODIFIER_FORM_ID = 'pricing-modifier-drawer-form'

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
  const { currencies } = useCurrencies()
  const form = usePricingModifierForm({
    modifier,
    models,
    priceVersions,
    onClose,
  })

  return (
    <DetailSheet
      open={open}
      onClose={onClose}
      size='md'
      title={
        form.isEdit ? `编辑调价规则：${modifier?.name}` : '新建峰谷与调价规则'
      }
      description='配置时段倍率、执行模式与叠加策略，实时计算精确有理数折扣。'
      footer={
        <>
          <Button type='button' variant='outline' onClick={onClose}>
            取消
          </Button>
          <Button
            type='submit'
            form={MODIFIER_FORM_ID}
            disabled={form.isPending}
          >
            {form.isPending ? '保存中…' : '保存调价规则'}
          </Button>
        </>
      }
    >
      <form
        id={MODIFIER_FORM_ID}
        onSubmit={form.handleSubmit}
        className='space-y-5'
      >
        {form.error && (
          <Alert variant='destructive'>
            <AlertDescription>{form.error}</AlertDescription>
          </Alert>
        )}

        <div className='space-y-2'>
          <p className='flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-secondary)]'>
            <Sparkles className='size-3.5 text-[var(--brand-primary)]' />{' '}
            快速预设模板
          </p>
          <div className='flex flex-wrap gap-2'>
            {MODIFIER_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type='button'
                onClick={() => form.applyPreset(preset.id)}
                className={cn(
                  'rounded-lg border px-3 py-1.5 text-[12px] whitespace-nowrap transition-colors',
                  form.activePreset === preset.id
                    ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] font-semibold text-[var(--brand-on-soft)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-subtle)] hover:text-[var(--text-primary)]'
                )}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        <div className='grid gap-4 sm:grid-cols-2'>
          <div className='grid gap-1.5 sm:col-span-2'>
            <Label htmlFor='pm-name'>规则名称</Label>
            <Input
              id='pm-name'
              value={form.name}
              onChange={(e) => form.setName(e.target.value)}
              placeholder='例如 DeepSeek 闲时五折'
              required
            />
          </div>

          <div className='grid min-w-0 gap-1.5'>
            <Label htmlFor='pm-layer'>规则层级</Label>
            <Select
              value={form.layer}
              disabled={form.isEdit}
              onValueChange={(v) => form.setLayer(v as ModifierLayer)}
            >
              <SelectTrigger id='pm-layer' className='w-full min-w-0'>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value='PRODUCT'>产品层 (PRODUCT)</SelectItem>
                <SelectItem value='COMMERCIAL'>商业层 (COMMERCIAL)</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className='grid min-w-0 gap-1.5'>
            <Label htmlFor='pm-priority'>优先级（越小越优先）</Label>
            <Input
              id='pm-priority'
              type='number'
              value={form.priority}
              onChange={(e) => form.setPriority(e.target.value)}
              className='font-mono-tabular'
              required
            />
          </div>

          <div className='grid min-w-0 gap-1.5'>
            <Label htmlFor='pm-kind'>调价方式</Label>
            <Select
              value={form.kind}
              disabled={form.isEdit}
              onValueChange={(v) => form.setKind(v as ModifierKind)}
            >
              <SelectTrigger id='pm-kind' className='w-full min-w-0'>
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

          <div className='grid min-w-0 gap-1.5'>
            <Label htmlFor='pm-stacking'>叠加策略</Label>
            <Select
              value={form.stacking}
              onValueChange={(v) => form.setStacking(v as StackingPolicy)}
            >
              <SelectTrigger id='pm-stacking' className='w-full min-w-0'>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value='MULTIPLY'>累乘叠加 (MULTIPLY)</SelectItem>
                <SelectItem
                  value='BEST_FOR_CUSTOMER'
                  disabled={form.kind === 'EXACT_RATE_CARD'}
                >
                  客户最优惠 (BEST_FOR_CUSTOMER)
                </SelectItem>
                <SelectItem value='EXCLUSIVE'>独占生效 (EXCLUSIVE)</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className='sm:col-span-2'>
            {form.kind === 'MULTIPLIER' ? (
              <div className='grid gap-1.5'>
                <Label htmlFor='pm-mult'>
                  倍率（支持小数如 0.5 / 0.8，或精确分数如 1/2 / 4/5）
                </Label>
                <div className='flex flex-wrap items-center gap-3'>
                  <Input
                    id='pm-mult'
                    value={form.multiplierInput}
                    onChange={(e) => form.setMultiplierInput(e.target.value)}
                    placeholder='0.5'
                    className='font-mono-tabular w-36 font-semibold'
                    required
                  />
                  {form.multiplierPreview ? (
                    <span className='font-mono-tabular rounded-lg border border-[var(--brand-border)] bg-[var(--brand-soft)] px-2.5 py-1.5 text-[12px] font-semibold whitespace-nowrap text-[var(--brand-on-soft)]'>
                      精确分数 {form.multiplierPreview.r.numerator} /{' '}
                      {form.multiplierPreview.r.denominator} ·{' '}
                      {(
                        (Number(form.multiplierPreview.r.numerator) /
                          Number(form.multiplierPreview.r.denominator)) *
                        100
                      ).toFixed(1)}
                      %
                    </span>
                  ) : (
                    <span className='text-[12px] text-[var(--status-danger)]'>
                      请输入大于 0 的小数或分数
                    </span>
                  )}
                </div>
              </div>
            ) : (
              <div className='grid gap-1.5'>
                <Label htmlFor='pm-rate-card'>
                  目标价卡版本（rate_card_price_version_id）
                </Label>
                <Select
                  value={form.selectedRateCardId}
                  onValueChange={form.setRateCardId}
                >
                  <SelectTrigger id='pm-rate-card' className='w-full min-w-0'>
                    <SelectValue placeholder='选择要切换的目标价卡' />
                  </SelectTrigger>
                  <SelectContent>
                    {form.filteredRateCards.map((pv) => {
                      const model = models.find((m) => m.id === pv.model_id)
                      return (
                        <SelectItem key={pv.id} value={pv.id}>
                          {model?.public_id ?? '*'} · {pv.operation} · {pv.side}{' '}
                          · {pv.currency} · v{pv.version}
                        </SelectItem>
                      )
                    })}
                  </SelectContent>
                </Select>
                {form.filteredRateCards.length === 0 && (
                  <p className='text-[12px] text-[var(--text-muted)]'>
                    当前匹配范围暂无兼容价卡；指定模型或操作价卡需在下方匹配范围中选择对应模型与操作。
                  </p>
                )}
              </div>
            )}
          </div>
        </div>

        <ModifierTimeWindowSection
          tz={form.tz}
          startTime={form.startTime}
          endTime={form.endTime}
          selectedDays={form.selectedDays}
          timeWindows={form.timeWindows}
          pendingSplitPreview={form.pendingSplitPreview}
          windowError={form.windowError}
          onTzChange={form.setTz}
          onStartTimeChange={form.setStartTime}
          onEndTimeChange={form.setEndTime}
          onToggleWeekday={form.handleToggleWeekday}
          onAddTimeWindow={form.handleAddTimeWindow}
          onRemoveTimeWindow={form.handleRemoveTimeWindow}
        />

        <ModifierMatchScopeSection
          currencies={currencies}
          models={models}
          orgs={orgs}
          channels={channels}
          {...form.matchFields}
          onChange={form.handleMatchFieldChange}
        />

        <div className='grid gap-4 sm:grid-cols-2'>
          <div className='grid gap-1.5'>
            <Label htmlFor='pm-eff-from'>生效开始时间（可选）</Label>
            <Input
              id='pm-eff-from'
              type='datetime-local'
              step={1}
              value={form.effectiveFrom}
              onChange={(e) => form.setEffectiveFrom(e.target.value)}
              className='font-mono-tabular'
            />
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='pm-eff-to'>生效结束时间（可选）</Label>
            <Input
              id='pm-eff-to'
              type='datetime-local'
              step={1}
              value={form.effectiveTo}
              onChange={(e) => form.setEffectiveTo(e.target.value)}
              className='font-mono-tabular'
            />
          </div>
        </div>

        <div className='flex items-center justify-between gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3.5 py-3'>
          <div>
            <Label
              htmlFor='pm-enabled'
              className='text-[13px] font-semibold text-[var(--text-primary)]'
            >
              立即启用
            </Label>
            <p className='mt-0.5 text-[12px] text-[var(--text-muted)]'>
              保存后立即参与符合匹配条件的新请求计费
            </p>
          </div>
          <Switch
            id='pm-enabled'
            checked={form.enabled}
            onCheckedChange={form.setEnabled}
          />
        </div>
      </form>
    </DetailSheet>
  )
}
