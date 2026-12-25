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
import { type ApiKeySpendWindow } from '@/api/observability'

type KeyLimitsAndScheduleFieldsProps = {
  orgCurrency: string
  isRevoked: boolean
  rpmLimit: string
  tpmLimit: string
  maxConcurrency: string
  spendLimit: string
  spendWindow: ApiKeySpendWindow
  expiresAt: string
  enabled: boolean
  onRpmLimitChange: (value: string) => void
  onTpmLimitChange: (value: string) => void
  onMaxConcurrencyChange: (value: string) => void
  onSpendLimitChange: (value: string) => void
  onSpendWindowChange: (value: ApiKeySpendWindow) => void
  onExpiresAtChange: (value: string) => void
  onEnabledChange: (checked: boolean) => void
}

export function KeyLimitsAndScheduleFields({
  orgCurrency,
  isRevoked,
  rpmLimit,
  tpmLimit,
  maxConcurrency,
  spendLimit,
  spendWindow,
  expiresAt,
  enabled,
  onRpmLimitChange,
  onTpmLimitChange,
  onMaxConcurrencyChange,
  onSpendLimitChange,
  onSpendWindowChange,
  onExpiresAtChange,
  onEnabledChange,
}: KeyLimitsAndScheduleFieldsProps) {
  return (
    <>
      <div className='grid gap-3 sm:grid-cols-3'>
        <div className='space-y-1.5'>
          <Label htmlFor='ak-rpm' className='text-[12.5px] font-semibold'>
            RPM 限流
          </Label>
          <Input
            id='ak-rpm'
            type='number'
            value={rpmLimit}
            disabled={isRevoked}
            onChange={(event) => onRpmLimitChange(event.target.value)}
            placeholder='不限'
            className='font-mono-tabular'
          />
        </div>
        <div className='space-y-1.5'>
          <Label htmlFor='ak-tpm' className='text-[12.5px] font-semibold'>
            TPM 限流
          </Label>
          <Input
            id='ak-tpm'
            type='number'
            value={tpmLimit}
            disabled={isRevoked}
            onChange={(event) => onTpmLimitChange(event.target.value)}
            placeholder='不限'
            className='font-mono-tabular'
          />
        </div>
        <div className='space-y-1.5'>
          <Label htmlFor='ak-conc' className='text-[12.5px] font-semibold'>
            最大并发
          </Label>
          <Input
            id='ak-conc'
            type='number'
            value={maxConcurrency}
            disabled={isRevoked}
            onChange={(event) => onMaxConcurrencyChange(event.target.value)}
            placeholder='不限'
            className='font-mono-tabular'
          />
        </div>
      </div>

      <div className='grid gap-4 sm:grid-cols-2'>
        <div className='space-y-1.5'>
          <Label htmlFor='ak-spend' className='text-[12.5px] font-semibold'>
            消费上限（{orgCurrency}，可选）
          </Label>
          <div className='relative'>
            <Input
              id='ak-spend'
              value={spendLimit}
              disabled={isRevoked}
              onChange={(event) => onSpendLimitChange(event.target.value)}
              placeholder='留空不限'
              className='font-mono-tabular pr-14 font-semibold'
            />
            <span className='font-mono-tabular pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-[11.5px] font-medium text-[var(--text-muted)]'>
              {orgCurrency}
            </span>
          </div>
        </div>
        <div className='space-y-1.5'>
          <Label htmlFor='ak-window' className='text-[12.5px] font-semibold'>
            消费限额周期
          </Label>
          <Select
            value={spendWindow}
            disabled={isRevoked}
            onValueChange={(value) =>
              onSpendWindowChange(value as ApiKeySpendWindow)
            }
          >
            <SelectTrigger id='ak-window' className='font-mono-tabular w-full'>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='DAILY'>每日（DAILY）</SelectItem>
              <SelectItem value='MONTHLY'>每月（MONTHLY）</SelectItem>
              <SelectItem value='LIFETIME'>累计（LIFETIME）</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className='grid items-end gap-4 sm:grid-cols-2'>
        <div className='space-y-1.5'>
          <Label htmlFor='ak-exp' className='text-[12.5px] font-semibold'>
            过期时间（可选）
          </Label>
          <Input
            id='ak-exp'
            type='datetime-local'
            step={1}
            value={expiresAt}
            disabled={isRevoked}
            onChange={(event) => onExpiresAtChange(event.target.value)}
            className='font-mono-tabular text-[12.5px]'
          />
        </div>
        <div className='flex h-9 items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3'>
          <Label htmlFor='ak-enabled' className='text-[12.5px] font-semibold'>
            启用状态
          </Label>
          <Switch
            id='ak-enabled'
            checked={isRevoked ? false : enabled}
            disabled={isRevoked}
            onCheckedChange={(checked) => {
              if (!isRevoked) onEnabledChange(checked)
            }}
          />
        </div>
      </div>
    </>
  )
}
