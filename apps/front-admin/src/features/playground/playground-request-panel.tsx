import { Link } from '@tanstack/react-router'
import { type PlaygroundOperation } from '@gateway/ai/values'
import {
  ROUTING_SUFFIXES,
  type OptionalRoutingSuffix,
  type RoutingSuffix,
} from '@gateway/console-ui/lib/playground-utils'
import { cn } from '@gateway/console-ui/lib/utils'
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
import { ArrowUpRight, Copy, Eye, EyeOff, Play, Square } from 'lucide-react'
import { type AdminModel } from '@/api/catalog'

export function PlaygroundRequestPanel({
  protocol,
  canStream,
  modelOptions,
  hasCatalogModels,
  useCustomInput,
  customModelMode,
  customModelInput,
  resolvedCatalogBase,
  routingSuffix,
  activeSuffix,
  effectiveModel,
  apiKey,
  showKey,
  maxTokens,
  temperature,
  stream,
  systemPrompt,
  userPrompt,
  running,
  onToggleCustomMode,
  onSuffixClick,
  onCustomModelInputChange,
  onSelectCatalogModel,
  onApiKeyChange,
  onToggleShowKey,
  onMaxTokensChange,
  onTemperatureChange,
  onStreamChange,
  onSystemPromptChange,
  onUserPromptChange,
  onRun,
  onCopyCurl,
  onStop,
}: {
  protocol: PlaygroundOperation
  canStream: boolean
  modelOptions: readonly AdminModel[]
  hasCatalogModels: boolean
  useCustomInput: boolean
  customModelMode: boolean
  customModelInput: string
  resolvedCatalogBase: string
  routingSuffix: OptionalRoutingSuffix
  activeSuffix: OptionalRoutingSuffix
  effectiveModel: string
  apiKey: string
  showKey: boolean
  maxTokens: string
  temperature: string
  stream: boolean
  systemPrompt: string
  userPrompt: string
  running: boolean
  onToggleCustomMode: (checked: boolean) => void
  onSuffixClick: (suffix: RoutingSuffix) => void
  onCustomModelInputChange: (val: string) => void
  onSelectCatalogModel: (val: string) => void
  onApiKeyChange: (val: string) => void
  onToggleShowKey: () => void
  onMaxTokensChange: (val: string) => void
  onTemperatureChange: (val: string) => void
  onStreamChange: (val: boolean) => void
  onSystemPromptChange: (val: string) => void
  onUserPromptChange: (val: string) => void
  onRun: () => void
  onCopyCurl: () => void
  onStop: () => void
}) {
  return (
    <div className='token-card col-span-12 flex flex-col justify-between gap-4 p-5 xl:col-span-5'>
      <div className='space-y-4'>
        <div className='space-y-2'>
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <Label htmlFor='pg-model' className='text-[12.5px] font-semibold'>
              模型名称（支持 :floor / :nitro / :thinking）
            </Label>
            <div className='flex flex-wrap items-center gap-2'>
              <div className='flex items-center gap-1'>
                {ROUTING_SUFFIXES.map((suffix) => (
                  <button
                    key={suffix}
                    type='button'
                    aria-pressed={activeSuffix === suffix}
                    onClick={() => onSuffixClick(suffix)}
                    className={cn(
                      'font-mono-tabular rounded-md border px-2 py-0.5 text-[11px] transition-colors',
                      activeSuffix === suffix
                        ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] font-semibold text-[var(--brand-on-soft)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    )}
                  >
                    {suffix}
                  </button>
                ))}
              </div>
              {hasCatalogModels && (
                <label className='inline-flex cursor-pointer items-center gap-1.5 text-[11.5px] font-medium text-[var(--text-secondary)] select-none'>
                  <Switch
                    id='pg-custom-model-toggle'
                    checked={customModelMode}
                    onCheckedChange={onToggleCustomMode}
                    className='scale-75'
                  />
                  <span>自定义模型 ID</span>
                </label>
              )}
            </div>
          </div>
          {useCustomInput ? (
            <Input
              id='pg-model'
              value={customModelInput}
              placeholder={
                hasCatalogModels
                  ? '输入自定义模型 ID 或带路由后缀的模型名'
                  : '选择模型或填写模型 ID'
              }
              onChange={(event) => onCustomModelInputChange(event.target.value)}
              className='font-mono-tabular'
            />
          ) : (
            <div className='space-y-1.5'>
              <Select
                value={resolvedCatalogBase}
                onValueChange={(next) => {
                  if (next) onSelectCatalogModel(next)
                }}
              >
                <SelectTrigger
                  id='pg-model'
                  aria-label='模型名称'
                  className='font-mono-tabular w-full'
                >
                  <SelectValue placeholder='从模型目录选择' />
                </SelectTrigger>
                <SelectContent>
                  {modelOptions.map((item) => (
                    <SelectItem key={item.id} value={item.public_id}>
                      {item.public_id}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {routingSuffix && effectiveModel && (
                <div className='font-mono-tabular text-[11.5px] text-[var(--brand-text)]'>
                  实际请求模型：{effectiveModel}
                </div>
              )}
            </div>
          )}
        </div>

        <div className='space-y-1.5'>
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <Label htmlFor='pg-apikey' className='text-[12.5px] font-semibold'>
              推理 API Key
            </Label>
            <div className='flex items-center gap-2.5 text-[11.5px]'>
              <Link
                to='/api-keys'
                className='inline-flex items-center gap-0.5 font-medium text-[var(--brand-text)] hover:underline'
              >
                <span>前往全局 API Key</span>
                <ArrowUpRight className='size-3' aria-hidden='true' />
              </Link>
              <Link
                to='/quickstart'
                className='inline-flex items-center gap-0.5 font-medium text-[var(--text-secondary)] hover:text-[var(--brand-text)] hover:underline'
              >
                <span>60秒快速向导</span>
                <ArrowUpRight className='size-3' aria-hidden='true' />
              </Link>
            </div>
          </div>
          <div className='flex gap-2'>
            <Input
              id='pg-apikey'
              type={showKey ? 'text' : 'password'}
              autoComplete='new-password'
              spellCheck={false}
              value={apiKey}
              placeholder='sk_live_...'
              onChange={(event) => onApiKeyChange(event.target.value)}
              className='font-mono-tabular'
            />
            <Button
              type='button'
              variant='outline'
              size='icon'
              aria-label={showKey ? '隐藏 API Key' : '显示 API Key'}
              onClick={onToggleShowKey}
            >
              {showKey ? (
                <EyeOff className='size-4' />
              ) : (
                <Eye className='size-4' />
              )}
            </Button>
          </div>
        </div>

        {canStream && (
          <div className='grid grid-cols-3 gap-2.5'>
            <div className='rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-2.5'>
              <Label
                htmlFor='pg-max-tokens'
                className='text-[11px] font-medium text-[var(--text-muted)]'
              >
                Max Tokens
              </Label>
              <Input
                id='pg-max-tokens'
                type='number'
                min={1}
                value={maxTokens}
                onChange={(event) => onMaxTokensChange(event.target.value)}
                className='font-mono-tabular mt-1.5 h-8 border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-[13px] font-semibold'
              />
            </div>
            <div className='rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-2.5'>
              <Label
                htmlFor='pg-temp'
                className='text-[11px] font-medium text-[var(--text-muted)]'
              >
                Temperature
              </Label>
              <Input
                id='pg-temp'
                type='number'
                step='0.1'
                min={0}
                max={2}
                value={temperature}
                onChange={(event) => onTemperatureChange(event.target.value)}
                className='font-mono-tabular mt-1.5 h-8 border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-[13px] font-semibold'
              />
            </div>
            <div className='flex flex-col justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-2.5'>
              <Label
                htmlFor='pg-stream'
                className='text-[11px] font-medium text-[var(--text-muted)]'
              >
                启用流式输出（SSE）
              </Label>
              <div className='mt-1.5 flex h-8 items-center justify-between'>
                <span className='text-[12px] font-semibold text-[var(--brand-text)]'>
                  {stream ? '开启' : '关闭'}
                </span>
                <Switch
                  id='pg-stream'
                  checked={stream}
                  onCheckedChange={onStreamChange}
                />
              </div>
            </div>
          </div>
        )}

        {(canStream || protocol === 'rerank') && (
          <div className='space-y-1.5'>
            <Label htmlFor='pg-system' className='text-[12.5px] font-semibold'>
              {protocol === 'rerank' ? '候选文档（每行一条）' : 'System 提示词'}
            </Label>
            <Textarea
              id='pg-system'
              rows={2}
              value={systemPrompt}
              onChange={(event) => onSystemPromptChange(event.target.value)}
              className='bg-[var(--bg-surface-subtle)]'
            />
          </div>
        )}

        <div className='space-y-1.5'>
          <Label htmlFor='pg-user' className='text-[12.5px] font-semibold'>
            {canStream ? 'User 消息输入' : '提示词 / 输入内容'}
          </Label>
          <Textarea
            id='pg-user'
            rows={4}
            value={userPrompt}
            onChange={(event) => onUserPromptChange(event.target.value)}
          />
        </div>
      </div>

      <div className='flex flex-wrap items-center justify-between gap-2.5 border-t border-[var(--border-subtle)] pt-3.5'>
        <div className='flex flex-wrap items-center gap-2'>
          <Button disabled={running} onClick={onRun}>
            <Play className='size-3.5' />
            {running ? '请求中…' : '发送请求'}
          </Button>
          <Button type='button' variant='outline' onClick={onCopyCurl}>
            <Copy className='size-3.5' />
            复制 cURL
          </Button>
        </div>
        <Button
          type='button'
          variant='outline'
          disabled={!running}
          onClick={onStop}
        >
          <Square className='size-3.5' />
          停止
        </Button>
      </div>
    </div>
  )
}
