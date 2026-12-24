import { type TimeWindow } from '@gateway/kernel'
import { AlertCircle, Clock, Plus, X } from 'lucide-react'
import { type AdminModel } from '@/api/catalog'
import { type Channel } from '@/api/channels'
import { type CurrencyView } from '@/api/currencies'
import { type AdminOrg } from '@/api/ops'
import { formatCurrencyOptionLabel } from '@/lib/money'
import {
  formatTimeWindowLabel,
  OPERATION_OPTIONS,
  TIMEZONE_OPTIONS,
  WEEKDAY_OPTIONS,
} from '@/lib/pricing'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

export const MODIFIER_ANY_VALUE = '__any__'

export function ModifierTimeWindowSection({
  tz,
  startTime,
  endTime,
  selectedDays,
  timeWindows,
  pendingSplitPreview,
  windowError,
  onTzChange,
  onStartTimeChange,
  onEndTimeChange,
  onToggleWeekday,
  onAddTimeWindow,
  onRemoveTimeWindow,
}: {
  tz: string
  startTime: string
  endTime: string
  selectedDays: readonly number[]
  timeWindows: readonly TimeWindow[]
  pendingSplitPreview: readonly TimeWindow[] | null
  windowError: string | null
  onTzChange: (val: string) => void
  onStartTimeChange: (val: string) => void
  onEndTimeChange: (val: string) => void
  onToggleWeekday: (day: number) => void
  onAddTimeWindow: () => void
  onRemoveTimeWindow: (idx: number) => void
}) {
  return (
    <div className='space-y-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-4'>
      <div className='flex items-center justify-between gap-2'>
        <p className='flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text-primary)]'>
          <Clock className='size-3.5 text-[var(--brand-primary)]' />{' '}
          生效时间窗配置
        </p>
        <span className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
          支持跨午夜自动拆分
        </span>
      </div>

      <div className='grid gap-3 sm:grid-cols-[1.45fr_1fr_1fr]'>
        <div className='grid min-w-0 gap-1'>
          <Label
            htmlFor='pm-tz'
            className='text-[11.5px] text-[var(--text-muted)]'
          >
            时区 (IANA)
          </Label>
          <Select value={tz} onValueChange={onTzChange}>
            <SelectTrigger
              id='pm-tz'
              className='w-full min-w-0 bg-[var(--bg-surface)]'
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {TIMEZONE_OPTIONS.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className='grid min-w-0 gap-1'>
          <Label
            htmlFor='pm-start'
            className='text-[11.5px] text-[var(--text-muted)]'
          >
            开始 (HH:MM)
          </Label>
          <Input
            id='pm-start'
            value={startTime}
            onChange={(e) => onStartTimeChange(e.target.value)}
            placeholder='00:30'
            className='font-mono-tabular bg-[var(--bg-surface)]'
          />
        </div>
        <div className='grid min-w-0 gap-1'>
          <Label
            htmlFor='pm-end'
            className='text-[11.5px] text-[var(--text-muted)]'
          >
            结束 (HH:MM)
          </Label>
          <Input
            id='pm-end'
            value={endTime}
            onChange={(e) => onEndTimeChange(e.target.value)}
            placeholder='08:30'
            className='font-mono-tabular bg-[var(--bg-surface)]'
          />
        </div>
      </div>

      <div className='space-y-1.5'>
        <div className='flex items-center justify-between gap-2'>
          <span className='text-[11.5px] font-medium text-[var(--text-muted)]'>
            生效星期（不选表示每日）
          </span>
          <Button
            type='button'
            variant='outline'
            size='sm'
            className='h-7 bg-[var(--bg-surface)] px-2.5 text-[12px]'
            onClick={onAddTimeWindow}
          >
            <Plus className='size-3.5' /> 添加时间窗
          </Button>
        </div>
        <div className='grid grid-cols-7 gap-1.5'>
          {WEEKDAY_OPTIONS.map((day) => {
            const active = selectedDays.includes(day.value)
            return (
              <button
                key={day.value}
                type='button'
                onClick={() => onToggleWeekday(day.value)}
                className={cn(
                  'h-8 rounded-lg border text-[12px] whitespace-nowrap transition-colors',
                  active
                    ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] font-semibold text-[var(--brand-on-soft)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)]'
                )}
              >
                {day.label}
              </button>
            )
          })}
        </div>
      </div>

      {pendingSplitPreview && pendingSplitPreview.length > 1 && (
        <div className='flex items-start gap-2 rounded-lg border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-3 py-2.5 text-[12px] font-medium text-[var(--status-warning)]'>
          <AlertCircle aria-hidden='true' className='mt-0.5 size-4 shrink-0' />
          <span>
            检测到跨午夜时段，添加时将自动拆分为两段：
            {pendingSplitPreview.map(formatTimeWindowLabel).join(' + ')}
          </span>
        </div>
      )}
      {windowError && (
        <p className='text-[12px] font-medium text-[var(--status-danger)]'>
          {windowError}
        </p>
      )}

      {timeWindows.length > 0 && (
        <div className='flex flex-wrap gap-2 pt-0.5'>
          {timeWindows.map((tw, idx) => (
            <Badge
              key={`${tw.timezone}-${tw.start_minute}-${tw.end_minute}-${idx}`}
              variant='brand'
              className='font-mono-tabular gap-1.5 rounded-lg px-2.5 py-1 text-[11.5px]'
            >
              <span>{formatTimeWindowLabel(tw)}</span>
              <button
                type='button'
                aria-label='移除时间窗'
                className='rounded p-0.5 hover:bg-black/10'
                onClick={() => onRemoveTimeWindow(idx)}
              >
                <X className='size-3' />
              </button>
            </Badge>
          ))}
        </div>
      )}
    </div>
  )
}

export function ModifierMatchScopeSection({
  currencies,
  models,
  orgs,
  channels,
  matchSide,
  matchCurrency,
  matchModel,
  matchOperation,
  matchExecMode,
  matchOrgId,
  matchChannelId,
  matchCustomerGroup,
  onChange,
}: {
  currencies: readonly CurrencyView[]
  models: readonly AdminModel[]
  orgs: readonly AdminOrg[]
  channels: readonly Channel[]
  matchSide: string
  matchCurrency: string
  matchModel: string
  matchOperation: string
  matchExecMode: string
  matchOrgId: string
  matchChannelId: string
  matchCustomerGroup: string
  onChange: (
    field:
      | 'matchSide'
      | 'matchCurrency'
      | 'matchModel'
      | 'matchOperation'
      | 'matchExecMode'
      | 'matchOrgId'
      | 'matchChannelId'
      | 'matchCustomerGroup',
    value: string
  ) => void
}) {
  return (
    <div className='space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-4'>
      <div className='flex items-center justify-between gap-2'>
        <p className='text-[13px] font-semibold text-[var(--text-primary)]'>
          匹配范围条件
        </p>
        <span className='text-[11.5px] text-[var(--text-muted)]'>
          全部不限即全局适用
        </span>
      </div>
      <div className='grid gap-3 sm:grid-cols-2'>
        <div className='grid min-w-0 gap-1'>
          <Label htmlFor='pm-m-side' className='text-[11.5px]'>
            侧别
          </Label>
          <Select
            value={matchSide}
            onValueChange={(v) => onChange('matchSide', v)}
          >
            <SelectTrigger
              id='pm-m-side'
              className='w-full min-w-0 bg-[var(--bg-surface)]'
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={MODIFIER_ANY_VALUE}>不限</SelectItem>
              <SelectItem value='CUSTOMER'>客户售价 (CUSTOMER)</SelectItem>
              <SelectItem value='SUPPLIER'>供应商成本 (SUPPLIER)</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className='grid min-w-0 gap-1'>
          <Label htmlFor='pm-m-cur' className='text-[11.5px]'>
            币种
          </Label>
          <Select
            value={matchCurrency}
            onValueChange={(v) => onChange('matchCurrency', v)}
          >
            <SelectTrigger
              id='pm-m-cur'
              className='w-full min-w-0 bg-[var(--bg-surface)]'
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={MODIFIER_ANY_VALUE}>不限</SelectItem>
              {currencies.map((item) => (
                <SelectItem key={item.code} value={item.code}>
                  {formatCurrencyOptionLabel(item)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className='grid min-w-0 gap-1'>
          <Label htmlFor='pm-m-model' className='text-[11.5px]'>
            模型
          </Label>
          <Select
            value={matchModel}
            onValueChange={(v) => onChange('matchModel', v)}
          >
            <SelectTrigger
              id='pm-m-model'
              className='w-full min-w-0 bg-[var(--bg-surface)]'
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={MODIFIER_ANY_VALUE}>不限</SelectItem>
              {models.map((item) => (
                <SelectItem key={item.id} value={item.public_id}>
                  {item.public_id}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className='grid min-w-0 gap-1'>
          <Label htmlFor='pm-m-op' className='text-[11.5px]'>
            操作
          </Label>
          <Select
            value={matchOperation}
            onValueChange={(v) => onChange('matchOperation', v)}
          >
            <SelectTrigger
              id='pm-m-op'
              className='w-full min-w-0 bg-[var(--bg-surface)]'
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={MODIFIER_ANY_VALUE}>不限</SelectItem>
              {OPERATION_OPTIONS.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className='grid min-w-0 gap-1'>
          <Label htmlFor='pm-m-exec' className='text-[11.5px]'>
            执行模式
          </Label>
          <Select
            value={matchExecMode}
            onValueChange={(v) => onChange('matchExecMode', v)}
          >
            <SelectTrigger
              id='pm-m-exec'
              className='w-full min-w-0 bg-[var(--bg-surface)]'
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={MODIFIER_ANY_VALUE}>不限</SelectItem>
              <SelectItem value='SYNC'>实时同步 (SYNC)</SelectItem>
              <SelectItem value='BATCH'>批量异步 (BATCH)</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className='grid min-w-0 gap-1'>
          <Label htmlFor='pm-m-org' className='text-[11.5px]'>
            目标组织
          </Label>
          <Select
            value={matchOrgId}
            onValueChange={(v) => onChange('matchOrgId', v)}
          >
            <SelectTrigger
              id='pm-m-org'
              className='w-full min-w-0 bg-[var(--bg-surface)]'
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={MODIFIER_ANY_VALUE}>不限</SelectItem>
              {orgs.map((org) => (
                <SelectItem key={org.id} value={org.id}>
                  {org.name} ({org.settlement_currency})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className='grid min-w-0 gap-1'>
          <Label htmlFor='pm-m-ch' className='text-[11.5px]'>
            目标渠道
          </Label>
          <Select
            value={matchChannelId}
            onValueChange={(v) => onChange('matchChannelId', v)}
          >
            <SelectTrigger
              id='pm-m-ch'
              className='w-full min-w-0 bg-[var(--bg-surface)]'
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={MODIFIER_ANY_VALUE}>不限</SelectItem>
              {channels.map((ch) => (
                <SelectItem key={ch.id} value={ch.id}>
                  {ch.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className='grid min-w-0 gap-1'>
          <Label htmlFor='pm-m-grp' className='text-[11.5px]'>
            客户组 ID（可选）
          </Label>
          <Input
            id='pm-m-grp'
            value={matchCustomerGroup}
            onChange={(e) => onChange('matchCustomerGroup', e.target.value)}
            placeholder='vip / enterprise'
            className='bg-[var(--bg-surface)]'
          />
        </div>
      </div>
    </div>
  )
}
