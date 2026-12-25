import { PasswordInput } from '@gateway/console-ui/form/password-input'
import { cn } from '@gateway/console-ui/lib/utils'
import { Badge } from '@gateway/console-ui/ui/badge'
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
import { Check } from 'lucide-react'
import {
  PROVIDER_CATEGORY_LABELS,
  type ProviderPresetSummary,
} from '@/lib/provider-presets'
import { ProviderBadge } from '@/components/display/provider-badge'

type QuickstartProviderStepProps = {
  groupedPresets: readonly (readonly [
    string,
    readonly ProviderPresetSummary[],
  ])[]
  selectedCategory: string
  visibleCategoryPresets: readonly ProviderPresetSummary[]
  presetKey: string
  channelName: string
  baseUrl: string
  apiKey: string
  keyLabel: string
  onCategoryChange: (category: string) => void
  onPresetChange: (presetKey: string) => void
  onChannelNameChange: (value: string) => void
  onBaseUrlChange: (value: string) => void
  onApiKeyChange: (value: string) => void
  onKeyLabelChange: (value: string) => void
}

export function QuickstartProviderStep({
  groupedPresets,
  selectedCategory,
  visibleCategoryPresets,
  presetKey,
  channelName,
  baseUrl,
  apiKey,
  keyLabel,
  onCategoryChange,
  onPresetChange,
  onChannelNameChange,
  onBaseUrlChange,
  onApiKeyChange,
  onKeyLabelChange,
}: QuickstartProviderStepProps) {
  return (
    <section className='token-card flex flex-col gap-4 border-[var(--brand-border)] p-5'>
      <div className='flex items-center justify-between gap-2'>
        <h2 className='text-[15px] font-semibold text-[var(--text-primary)]'>
          2. 配置上游供应商与密钥
        </h2>
        <Badge variant='brand' className='font-mono-tabular'>
          AES-256-GCM 加密
        </Badge>
      </div>

      <div
        role='tablist'
        aria-label='供应商分类'
        className='no-scrollbar flex items-center gap-1 overflow-x-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-1'
      >
        {groupedPresets.map(([category]) => {
          const active = selectedCategory === category
          return (
            <button
              key={category}
              type='button'
              role='tab'
              aria-selected={active}
              onClick={() => onCategoryChange(category)}
              className={cn(
                'shrink-0 rounded-md px-2.5 py-1 text-[12px] transition-colors',
                active
                  ? 'bg-[var(--bg-surface)] font-semibold text-[var(--brand-on-soft)] shadow-xs'
                  : 'font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              )}
            >
              {PROVIDER_CATEGORY_LABELS[
                category as keyof typeof PROVIDER_CATEGORY_LABELS
              ] ?? category}
            </button>
          )
        })}
      </div>

      <div className='grid grid-cols-2 gap-2.5 sm:grid-cols-3'>
        {visibleCategoryPresets.slice(0, 6).map((item) => {
          const selected = presetKey === item.key
          return (
            <button
              key={item.key}
              type='button'
              aria-pressed={selected}
              onClick={() => onPresetChange(item.key)}
              className={cn(
                'allow-wrap flex items-center justify-between rounded-xl border p-3 text-left transition-colors',
                selected
                  ? 'border-2 border-[var(--brand-primary)] bg-[var(--brand-soft)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-subtle)]'
              )}
            >
              <span className='flex min-w-0 items-center gap-2'>
                <ProviderBadge provider={item.key} />
                <span className='flex min-w-0 flex-col'>
                  <span
                    className={cn(
                      'truncate text-[12.5px]',
                      selected
                        ? 'font-semibold text-[var(--brand-on-soft)]'
                        : 'font-medium text-[var(--text-primary)]'
                    )}
                  >
                    {item.display_name}
                  </span>
                  <span className='font-mono-tabular truncate text-[11px] text-[var(--text-muted)]'>
                    {item.key}
                  </span>
                </span>
              </span>
              {selected && (
                <span className='flex size-4 shrink-0 items-center justify-center rounded-full bg-[var(--brand-primary)] text-white'>
                  <Check className='size-2.5' />
                </span>
              )}
            </button>
          )
        })}
      </div>

      <div className='grid gap-3.5 sm:grid-cols-2'>
        <div className='grid gap-1.5'>
          <Label htmlFor='qs-preset'>供应商预设</Label>
          <Select value={presetKey} onValueChange={onPresetChange}>
            <SelectTrigger id='qs-preset' className='w-full'>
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
        <div className='grid gap-1.5'>
          <Label htmlFor='qs-channel-name'>渠道名称</Label>
          <Input
            id='qs-channel-name'
            required
            value={channelName}
            onChange={(event) => onChannelNameChange(event.target.value)}
            placeholder='OpenAI Primary'
          />
        </div>
        <div className='grid gap-1.5 sm:col-span-2'>
          <Label htmlFor='qs-base-url'>上游 Base URL</Label>
          <Input
            id='qs-base-url'
            required
            value={baseUrl}
            onChange={(event) => onBaseUrlChange(event.target.value)}
            placeholder='https://api.openai.com'
            className='font-mono-tabular'
          />
        </div>
        <div className='grid gap-1.5'>
          <Label htmlFor='qs-api-key'>
            上游 API Key（AES-256-GCM 加密存储）
          </Label>
          <PasswordInput
            id='qs-api-key'
            required
            autoComplete='new-password'
            spellCheck={false}
            value={apiKey}
            onChange={(event) => onApiKeyChange(event.target.value)}
            placeholder='sk-...'
            inputClassName='font-mono-tabular'
          />
        </div>
        <div className='grid gap-1.5'>
          <Label htmlFor='qs-key-label'>密钥标签</Label>
          <Input
            id='qs-key-label'
            value={keyLabel}
            onChange={(event) => onKeyLabelChange(event.target.value)}
            placeholder='primary'
            className='font-mono-tabular'
          />
        </div>
      </div>
    </section>
  )
}
