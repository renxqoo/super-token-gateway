import { type TimeWindow } from '@gateway/kernel'
import { Clock, Plus, X } from 'lucide-react'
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
    <div className='space-y-3 rounded-md border p-3'>
      <p className='flex items-center gap-1.5 text-xs font-semibold'>
        <Clock className='size-3.5' /> 峰谷时间窗（可选，留空表示全时段生效）
      </p>
      <div className='grid gap-3 sm:grid-cols-12'>
        <div className='grid gap-1 sm:col-span-5'>
          <Label htmlFor='pm-tz' className='text-xs'>
            时区 (IANA)
          </Label>
          <Select value={tz} onValueChange={onTzChange}>
            <SelectTrigger id='pm-tz'>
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
        <div className='grid gap-1 sm:col-span-2'>
          <Label htmlFor='pm-start' className='text-xs'>
            开始 (HH:MM)
          </Label>
          <Input
            id='pm-start'
            value={startTime}
            onChange={(e) => onStartTimeChange(e.target.value)}
            placeholder='00:30'
            className='font-mono'
          />
        </div>
        <div className='grid gap-1 sm:col-span-2'>
          <Label htmlFor='pm-end' className='text-xs'>
            结束 (HH:MM)
          </Label>
          <Input
            id='pm-end'
            value={endTime}
            onChange={(e) => onEndTimeChange(e.target.value)}
            placeholder='08:30'
            className='font-mono'
          />
        </div>
        <div className='flex items-end sm:col-span-3'>
          <Button
            type='button'
            variant='outline'
            size='sm'
            className='w-full'
            onClick={onAddTimeWindow}
          >
            <Plus className='size-3.5' /> 添加时间窗
          </Button>
        </div>
      </div>

      <div className='flex flex-wrap items-center gap-1.5'>
        <span className='mr-1 text-xs text-muted-foreground'>
          生效星期（不选表示每日）：
        </span>
        {WEEKDAY_OPTIONS.map((day) => {
          const active = selectedDays.includes(day.value)
          return (
            <Button
              key={day.value}
              type='button'
              size='sm'
              variant={active ? 'default' : 'outline'}
              className='h-7 px-2.5 text-xs'
              onClick={() => onToggleWeekday(day.value)}
            >
              {day.label}
            </Button>
          )
        })}
      </div>

      {pendingSplitPreview && pendingSplitPreview.length > 1 && (
        <p className='text-xs text-amber-700 dark:text-amber-300'>
          检测到跨午夜时段，添加时将自动拆分为两段：
          {pendingSplitPreview.map(formatTimeWindowLabel).join(' + ')}
        </p>
      )}
      {windowError && <p className='text-xs text-destructive'>{windowError}</p>}

      {timeWindows.length > 0 && (
        <div className='flex flex-wrap gap-2 pt-1'>
          {timeWindows.map((tw, idx) => (
            <Badge
              key={`${tw.timezone}-${tw.start_minute}-${tw.end_minute}-${idx}`}
              variant='secondary'
              className='gap-1.5 font-mono text-xs'
            >
              <span>{formatTimeWindowLabel(tw)}</span>
              <button
                type='button'
                aria-label='移除时间窗'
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
    <div className='space-y-3 rounded-md border p-3'>
      <p className='text-xs font-semibold'>匹配范围（全部不限即全局适用）</p>
      <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-4'>
        <div className='grid gap-1'>
          <Label htmlFor='pm-m-side' className='text-xs'>
            侧别
          </Label>
          <Select
            value={matchSide}
            onValueChange={(v) => onChange('matchSide', v)}
          >
            <SelectTrigger id='pm-m-side'>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={MODIFIER_ANY_VALUE}>不限</SelectItem>
              <SelectItem value='CUSTOMER'>客户售价 (CUSTOMER)</SelectItem>
              <SelectItem value='SUPPLIER'>供应商成本 (SUPPLIER)</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className='grid gap-1'>
          <Label htmlFor='pm-m-cur' className='text-xs'>
            币种
          </Label>
          <Select
            value={matchCurrency}
            onValueChange={(v) => onChange('matchCurrency', v)}
          >
            <SelectTrigger id='pm-m-cur'>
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
        <div className='grid gap-1'>
          <Label htmlFor='pm-m-model' className='text-xs'>
            模型
          </Label>
          <Select
            value={matchModel}
            onValueChange={(v) => onChange('matchModel', v)}
          >
            <SelectTrigger id='pm-m-model'>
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
        <div className='grid gap-1'>
          <Label htmlFor='pm-m-op' className='text-xs'>
            操作
          </Label>
          <Select
            value={matchOperation}
            onValueChange={(v) => onChange('matchOperation', v)}
          >
            <SelectTrigger id='pm-m-op'>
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
        <div className='grid gap-1'>
          <Label htmlFor='pm-m-exec' className='text-xs'>
            执行模式
          </Label>
          <Select
            value={matchExecMode}
            onValueChange={(v) => onChange('matchExecMode', v)}
          >
            <SelectTrigger id='pm-m-exec'>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={MODIFIER_ANY_VALUE}>不限</SelectItem>
              <SelectItem value='SYNC'>实时同步 (SYNC)</SelectItem>
              <SelectItem value='BATCH'>批量异步 (BATCH)</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className='grid gap-1'>
          <Label htmlFor='pm-m-org' className='text-xs'>
            目标组织
          </Label>
          <Select
            value={matchOrgId}
            onValueChange={(v) => onChange('matchOrgId', v)}
          >
            <SelectTrigger id='pm-m-org'>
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
        <div className='grid gap-1'>
          <Label htmlFor='pm-m-ch' className='text-xs'>
            目标渠道
          </Label>
          <Select
            value={matchChannelId}
            onValueChange={(v) => onChange('matchChannelId', v)}
          >
            <SelectTrigger id='pm-m-ch'>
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
        <div className='grid gap-1'>
          <Label htmlFor='pm-m-grp' className='text-xs'>
            客户组 ID（可选）
          </Label>
          <Input
            id='pm-m-grp'
            value={matchCustomerGroup}
            onChange={(e) => onChange('matchCustomerGroup', e.target.value)}
            placeholder='vip / enterprise'
          />
        </div>
      </div>
    </div>
  )
}
