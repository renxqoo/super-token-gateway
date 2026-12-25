import { useState } from 'react'
import { playgroundLabels } from '@gateway/ai/playground'
import {
  playgroundOperations,
  type PlaygroundOperation,
} from '@gateway/ai/values'
import { SectionCard } from '@gateway/console-ui/page/section-card'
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
import { Textarea } from '@gateway/console-ui/ui/textarea'
import { publicInferenceDisplayPath } from '@gateway/contracts/public-inference'
import { Columns2, Trash2 } from 'lucide-react'
import { type MarketplaceModel } from '@/api/marketplace'
import {
  PlaygroundPresetsBar,
  type SavedPlaygroundPreset,
} from './playground-presets-bar'
import { isModelPriced, type RoutingSuffix } from './playground-types'

function ModelPickerField({
  id,
  label,
  value,
  placeholder,
  models,
  onChange,
}: {
  id: string
  label: string
  value: string
  placeholder: string
  models: MarketplaceModel[]
  onChange: (next: string) => void
}) {
  const inCatalog = models.some((item) => item.public_id === value)
  const [customInputOpen, setCustomInputOpen] = useState(
    () => Boolean(value) && models.length > 0 && !inCatalog
  )
  const showCustomInput =
    models.length === 0 || customInputOpen || (Boolean(value) && !inCatalog)

  return (
    <div className='grid min-w-0 gap-1.5'>
      <div className='flex items-center justify-between gap-2'>
        <Label htmlFor={id}>{label}</Label>
        {models.length > 0 && (
          <Button
            type='button'
            variant='ghost'
            size='sm'
            className='h-6 px-2 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            onClick={() => {
              if (showCustomInput) {
                setCustomInputOpen(false)
                if (!inCatalog) {
                  const firstPriced = models.find(isModelPriced)
                  if (firstPriced) {
                    onChange(firstPriced.public_id)
                  }
                }
              } else {
                setCustomInputOpen(true)
              }
            }}
          >
            {showCustomInput ? '从目录选择' : '自定义模型 ID'}
          </Button>
        )}
      </div>
      {showCustomInput ? (
        <Input
          id={id}
          list='client-pg-models'
          value={value}
          placeholder={placeholder}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <Select value={inCatalog ? value : ''} onValueChange={onChange}>
          <SelectTrigger
            id={id}
            aria-label={`选择在线${label}`}
            className='w-full min-w-0 [&>span]:truncate'
          >
            <SelectValue placeholder='从在线模型目录选择…' />
          </SelectTrigger>
          <SelectContent>
            {models.map((item) => {
              const priced = isModelPriced(item)
              return (
                <SelectItem
                  key={item.public_id}
                  value={item.public_id}
                  disabled={!priced}
                >
                  <span>
                    {item.display_name || item.public_id}（{item.public_id}）
                    {!priced ? '（暂未发布定价，暂不可调用）' : ''}
                  </span>
                </SelectItem>
              )
            })}
          </SelectContent>
        </Select>
      )}
    </div>
  )
}

export function PlaygroundHeaderActions({
  canStream,
  compareMode,
  historyLength,
  onToggleCompare,
  onClearHistory,
}: {
  canStream: boolean
  compareMode: boolean
  historyLength: number
  onToggleCompare: () => void
  onClearHistory: () => void
}) {
  return (
    <div className='flex flex-wrap gap-2'>
      {canStream && (
        <Button
          size='sm'
          variant={compareMode ? 'secondary' : 'outline'}
          onClick={onToggleCompare}
        >
          <Columns2 /> {compareMode ? '已开启双模型对比' : '双模型对比'}
        </Button>
      )}
      {historyLength > 0 && (
        <Button size='sm' variant='ghost' onClick={onClearHistory}>
          <Trash2 /> 清空对话（{historyLength / 2} 轮）
        </Button>
      )}
    </div>
  )
}

export type PlaygroundToolbarProps = {
  orgId: string | null
  isPersonal: boolean
  canManagePresets: boolean
  apiKeyFieldLabel: string
  apiKey: string
  protocol: PlaygroundOperation
  canStream: boolean
  compareMode: boolean
  modelOptions: MarketplaceModel[]
  modelA: string
  modelB: string
  defaultA: string
  defaultB: string
  targetA: string
  suffix: RoutingSuffix
  maxTokens: string
  temperature: string
  stream: boolean
  systemPrompt: string
  userPrompt: string
  onApiKeyChange: (value: string) => void
  onProtocolChange: (value: PlaygroundOperation) => void
  onModelAChange: (value: string) => void
  onModelBChange: (value: string) => void
  onSuffixChange: (value: RoutingSuffix) => void
  onMaxTokensChange: (value: string) => void
  onTemperatureChange: (value: string) => void
  onStreamChange: (checked: boolean) => void
  onSystemPromptChange: (value: string) => void
  onLoadPreset: (preset: SavedPlaygroundPreset) => void
}

export function PlaygroundToolbar({
  orgId,
  isPersonal,
  canManagePresets,
  apiKeyFieldLabel,
  apiKey,
  protocol,
  canStream,
  compareMode,
  modelOptions,
  modelA,
  modelB,
  defaultA,
  defaultB,
  targetA,
  suffix,
  maxTokens,
  temperature,
  stream,
  systemPrompt,
  userPrompt,
  onApiKeyChange,
  onProtocolChange,
  onModelAChange,
  onModelBChange,
  onSuffixChange,
  onMaxTokensChange,
  onTemperatureChange,
  onStreamChange,
  onSystemPromptChange,
  onLoadPreset,
}: PlaygroundToolbarProps) {
  return (
    <SectionCard title='参数配置' className='min-w-0'>
      <div className='grid min-w-0 gap-3.5'>
        <div className='grid min-w-0 gap-1.5'>
          <Label htmlFor='cpg-key'>{apiKeyFieldLabel}</Label>
          <Input
            id='cpg-key'
            type='password'
            autoComplete='new-password'
            spellCheck={false}
            placeholder='sk_live_...'
            value={apiKey}
            onChange={(event) => onApiKeyChange(event.target.value)}
          />
          <p className='text-[11px] text-[var(--text-muted)]'>
            仅保存在当前页面内存中用于本次代理调用，不会写入本地存储。
          </p>
        </div>
        <div className='grid min-w-0 gap-1.5'>
          <Label htmlFor='cpg-protocol'>协议 / 模态</Label>
          <Select
            value={protocol}
            onValueChange={(value) =>
              onProtocolChange(value as PlaygroundOperation)
            }
          >
            <SelectTrigger
              id='cpg-protocol'
              className='w-full min-w-0 [&>span]:truncate'
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {playgroundOperations.map((key) => (
                <SelectItem key={key} value={key}>
                  {`${playgroundLabels[key]} (${publicInferenceDisplayPath(key)})`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <ModelPickerField
          id='cpg-model-a'
          label={compareMode && canStream ? '模型 A' : '模型'}
          value={modelA}
          placeholder={defaultA || '输入自定义模型 ID'}
          models={modelOptions}
          onChange={onModelAChange}
        />
        <datalist id='client-pg-models'>
          {modelOptions.filter(isModelPriced).map((item) => (
            <option key={item.public_id} value={item.public_id} />
          ))}
        </datalist>
        {compareMode && canStream && (
          <ModelPickerField
            id='cpg-model-b'
            label='模型 B'
            value={modelB}
            placeholder={defaultB || targetA || '输入对比模型 ID'}
            models={modelOptions}
            onChange={onModelBChange}
          />
        )}
        <PlaygroundPresetsBar
          orgId={orgId}
          isPersonal={isPersonal}
          canManage={canManagePresets}
          currentState={{
            protocol,
            model: modelA,
            suffix,
            maxTokens,
            temperature,
            stream,
            systemPrompt,
            userPrompt,
          }}
          onLoadPreset={onLoadPreset}
        />
        {canStream && (
          <>
            <div className='grid gap-1.5'>
              <Label htmlFor='cpg-suffix'>路由策略后缀</Label>
              <Select
                value={suffix || 'none'}
                onValueChange={(value) =>
                  onSuffixChange(
                    value === 'none' ? '' : (value as RoutingSuffix)
                  )
                }
              >
                <SelectTrigger id='cpg-suffix' className='w-full'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value='none'>默认路由</SelectItem>
                  <SelectItem value=':floor'>最低价优先（:floor）</SelectItem>
                  <SelectItem value=':nitro'>最高吞吐优先（:nitro）</SelectItem>
                  <SelectItem value=':thinking'>
                    启用思考模式（:thinking）
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className='grid grid-cols-2 gap-3'>
              <div className='grid gap-1.5'>
                <Label htmlFor='cpg-max'>最大 Token</Label>
                <Input
                  id='cpg-max'
                  value={maxTokens}
                  onChange={(event) => onMaxTokensChange(event.target.value)}
                />
              </div>
              <div className='grid gap-1.5'>
                <Label htmlFor='cpg-temp'>Temperature</Label>
                <Input
                  id='cpg-temp'
                  value={temperature}
                  onChange={(event) => onTemperatureChange(event.target.value)}
                />
              </div>
            </div>
            <div className='flex items-center justify-between rounded-md border px-3 py-2'>
              <Label htmlFor='cpg-stream'>流式输出（SSE）</Label>
              <Switch
                id='cpg-stream'
                checked={stream}
                onCheckedChange={onStreamChange}
              />
            </div>
          </>
        )}
        {(canStream || protocol === 'rerank') && (
          <div className='grid gap-1.5'>
            <Label htmlFor='cpg-sys'>
              {protocol === 'rerank' ? '候选文档（每行一条）' : '系统提示词'}
            </Label>
            <Textarea
              id='cpg-sys'
              rows={3}
              value={systemPrompt}
              onChange={(event) => onSystemPromptChange(event.target.value)}
            />
          </div>
        )}
      </div>
    </SectionCard>
  )
}
