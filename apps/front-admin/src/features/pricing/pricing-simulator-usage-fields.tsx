import { type Operation } from '@gateway/ai/values'
import { cn } from '@gateway/console-ui/lib/utils'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@gateway/console-ui/ui/collapsible'
import { Input } from '@gateway/console-ui/ui/input'
import { Label } from '@gateway/console-ui/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { ChevronDown } from 'lucide-react'
import { type SimulatorUsageFieldsState } from './use-pricing-simulator'

export function PricingSimulatorUsageFields({
  operation,
  modality,
  fields,
  onChange,
  formulaExtrasOpen,
  onFormulaExtrasOpenChange,
}: {
  operation: Operation
  modality: 'text' | 'image' | 'video' | 'audio'
  fields: SimulatorUsageFieldsState
  onChange: <K extends keyof SimulatorUsageFieldsState>(
    field: K,
    value: SimulatorUsageFieldsState[K]
  ) => void
  formulaExtrasOpen: boolean
  onFormulaExtrasOpenChange: (open: boolean) => void
}) {
  return (
    <>
      <div className='space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-3.5'>
        <p className='text-[12px] font-semibold text-[var(--text-primary)]'>
          模拟用量与属性
        </p>

        {modality === 'text' && (
          <div className='grid grid-cols-2 gap-3'>
            <div className='grid gap-1'>
              <Label
                htmlFor='sim-in-tok'
                className='flex items-baseline justify-between gap-1 text-[11.5px] font-medium text-[var(--text-secondary)]'
              >
                <span>输入 Token</span>
                <span className='font-mono-tabular text-[10.5px] font-normal text-[var(--text-muted)]'>
                  input_tokens
                </span>
              </Label>
              <Input
                id='sim-in-tok'
                value={fields.inputTokens}
                onChange={(e) => onChange('inputTokens', e.target.value)}
                className='font-mono-tabular bg-[var(--bg-surface)] text-right'
              />
            </div>
            <div className='grid gap-1'>
              <Label
                htmlFor='sim-out-tok'
                className='flex items-baseline justify-between gap-1 text-[11.5px] font-medium text-[var(--text-secondary)]'
              >
                <span>输出 Token</span>
                <span className='font-mono-tabular text-[10.5px] font-normal text-[var(--text-muted)]'>
                  output_tokens
                </span>
              </Label>
              <Input
                id='sim-out-tok'
                value={fields.outputTokens}
                onChange={(e) => onChange('outputTokens', e.target.value)}
                className='font-mono-tabular bg-[var(--bg-surface)] text-right'
              />
            </div>
            <div className='grid gap-1'>
              <Label
                htmlFor='sim-cache-tok'
                className='flex items-baseline justify-between gap-1 text-[11.5px] font-medium text-[var(--text-secondary)]'
              >
                <span>缓存命中 Token</span>
                <span className='font-mono-tabular text-[10.5px] font-normal text-[var(--text-muted)]'>
                  cached_input_tokens
                </span>
              </Label>
              <Input
                id='sim-cache-tok'
                value={fields.cachedTokens}
                onChange={(e) => onChange('cachedTokens', e.target.value)}
                placeholder='0'
                className='font-mono-tabular bg-[var(--bg-surface)] text-right'
              />
            </div>
            <div className='grid gap-1'>
              <Label
                htmlFor='sim-reason-tok'
                className='flex items-baseline justify-between gap-1 text-[11.5px] font-medium text-[var(--text-secondary)]'
              >
                <span>推理思考 Token</span>
                <span className='font-mono-tabular text-[10.5px] font-normal text-[var(--text-muted)]'>
                  reasoning_tokens
                </span>
              </Label>
              <Input
                id='sim-reason-tok'
                value={fields.reasoningTokens}
                onChange={(e) => onChange('reasoningTokens', e.target.value)}
                placeholder='0'
                className='font-mono-tabular bg-[var(--bg-surface)] text-right'
              />
            </div>
            <div className='grid gap-1'>
              <Label
                htmlFor='sim-cw5m-tok'
                className='flex items-baseline justify-between gap-1 text-[11.5px] font-medium text-[var(--text-secondary)]'
              >
                <span>5m 缓存写入</span>
                <span className='font-mono-tabular text-[10.5px] font-normal text-[var(--text-muted)]'>
                  cache_write_5m
                </span>
              </Label>
              <Input
                id='sim-cw5m-tok'
                value={fields.cacheWrite5mTokens}
                onChange={(e) => onChange('cacheWrite5mTokens', e.target.value)}
                placeholder='0'
                className='font-mono-tabular bg-[var(--bg-surface)] text-right'
              />
            </div>
            <div className='grid gap-1'>
              <Label
                htmlFor='sim-cw1h-tok'
                className='flex items-baseline justify-between gap-1 text-[11.5px] font-medium text-[var(--text-secondary)]'
              >
                <span>1h 缓存写入</span>
                <span className='font-mono-tabular text-[10.5px] font-normal text-[var(--text-muted)]'>
                  cache_write_1h
                </span>
              </Label>
              <Input
                id='sim-cw1h-tok'
                value={fields.cacheWrite1hTokens}
                onChange={(e) => onChange('cacheWrite1hTokens', e.target.value)}
                placeholder='0'
                className='font-mono-tabular bg-[var(--bg-surface)] text-right'
              />
            </div>
            <div className='grid gap-1'>
              <Label
                htmlFor='sim-pages'
                className='flex items-baseline justify-between gap-1 text-[11.5px] font-medium text-[var(--text-secondary)]'
              >
                <span>文档页数</span>
                <span className='font-mono-tabular text-[10.5px] font-normal text-[var(--text-muted)]'>
                  pages
                </span>
              </Label>
              <Input
                id='sim-pages'
                value={fields.pagesCount}
                onChange={(e) => onChange('pagesCount', e.target.value)}
                placeholder='0'
                className='font-mono-tabular bg-[var(--bg-surface)] text-right'
              />
            </div>
            <div className='grid gap-1'>
              <Label
                htmlFor='sim-requests'
                className='flex items-baseline justify-between gap-1 text-[11.5px] font-medium text-[var(--text-secondary)]'
              >
                <span>请求次数</span>
                <span className='font-mono-tabular text-[10.5px] font-normal text-[var(--text-muted)]'>
                  requests
                </span>
              </Label>
              <Input
                id='sim-requests'
                value={fields.requestsCount}
                onChange={(e) => onChange('requestsCount', e.target.value)}
                placeholder='1'
                className='font-mono-tabular bg-[var(--bg-surface)] text-right'
              />
            </div>
            {operation === 'rerank' && (
              <div className='col-span-2 grid gap-1'>
                <Label
                  htmlFor='sim-search-units'
                  className='flex items-baseline justify-between gap-1 text-[11.5px] font-medium text-[var(--text-secondary)]'
                >
                  <span>检索单元</span>
                  <span className='font-mono-tabular text-[10.5px] font-normal text-[var(--text-muted)]'>
                    search_units
                  </span>
                </Label>
                <Input
                  id='sim-search-units'
                  value={fields.searchUnits}
                  onChange={(e) => onChange('searchUnits', e.target.value)}
                  placeholder='1'
                  className='font-mono-tabular bg-[var(--bg-surface)] text-right'
                />
              </div>
            )}
          </div>
        )}

        {modality === 'image' && (
          <div className='grid grid-cols-2 gap-3'>
            <div className='grid gap-1'>
              <Label htmlFor='sim-imgs' className='text-[11.5px]'>
                图片张数 (images)
              </Label>
              <Input
                id='sim-imgs'
                value={fields.imagesCount}
                onChange={(e) => onChange('imagesCount', e.target.value)}
                className='font-mono-tabular bg-[var(--bg-surface)] text-right'
              />
            </div>
            <div className='grid gap-1'>
              <Label htmlFor='sim-img-size' className='text-[11.5px]'>
                尺寸 (attrs.size)
              </Label>
              <Input
                id='sim-img-size'
                value={fields.attrSize}
                onChange={(e) => onChange('attrSize', e.target.value)}
                className='font-mono-tabular bg-[var(--bg-surface)]'
              />
            </div>
            <div className='col-span-2 grid gap-1'>
              <Label htmlFor='sim-img-qual' className='text-[11.5px]'>
                画质 (attrs.quality)
              </Label>
              <Input
                id='sim-img-qual'
                value={fields.attrQuality}
                onChange={(e) => onChange('attrQuality', e.target.value)}
                className='font-mono-tabular bg-[var(--bg-surface)]'
              />
            </div>
          </div>
        )}

        {modality === 'video' && (
          <div className='grid grid-cols-2 gap-3'>
            <div className='grid gap-1'>
              <Label htmlFor='sim-vid-sec' className='text-[11.5px]'>
                视频秒数 (video_seconds)
              </Label>
              <Input
                id='sim-vid-sec'
                value={fields.videoSeconds}
                onChange={(e) => onChange('videoSeconds', e.target.value)}
                className='font-mono-tabular bg-[var(--bg-surface)] text-right'
              />
            </div>
            <div className='grid gap-1'>
              <Label htmlFor='sim-vid-res' className='text-[11.5px]'>
                分辨率 (attrs.resolution)
              </Label>
              <Input
                id='sim-vid-res'
                value={fields.attrResolution}
                onChange={(e) => onChange('attrResolution', e.target.value)}
                className='font-mono-tabular bg-[var(--bg-surface)]'
              />
            </div>
            <div className='col-span-2 grid gap-1'>
              <Label htmlFor='sim-vid-audio' className='text-[11.5px]'>
                是否带音频 (attrs.has_audio)
              </Label>
              <Select
                value={fields.attrHasAudio}
                onValueChange={(v) =>
                  onChange('attrHasAudio', v as 'any' | 'true' | 'false')
                }
              >
                <SelectTrigger
                  id='sim-vid-audio'
                  className='w-full min-w-0 bg-[var(--bg-surface)]'
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value='any'>不指定</SelectItem>
                  <SelectItem value='true'>带音频 (true)</SelectItem>
                  <SelectItem value='false'>无音频 (false)</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        )}

        {modality === 'audio' && (
          <div className='grid grid-cols-2 gap-3'>
            <div className='grid gap-1'>
              <Label htmlFor='sim-aud-sec' className='text-[11.5px]'>
                音频秒数 (audio_seconds)
              </Label>
              <Input
                id='sim-aud-sec'
                value={fields.audioSeconds}
                onChange={(e) => onChange('audioSeconds', e.target.value)}
                className='font-mono-tabular bg-[var(--bg-surface)] text-right'
              />
            </div>
            {operation === 'music' ? (
              <div className='grid gap-1'>
                <Label htmlFor='sim-music-ms' className='text-[11.5px]'>
                  音乐时长 (music_ms)
                </Label>
                <Input
                  id='sim-music-ms'
                  value={fields.musicMs}
                  onChange={(e) => onChange('musicMs', e.target.value)}
                  className='font-mono-tabular bg-[var(--bg-surface)] text-right'
                />
              </div>
            ) : (
              <div className='grid gap-1'>
                <Label htmlFor='sim-chars' className='text-[11.5px]'>
                  输入字符数 (characters)
                </Label>
                <Input
                  id='sim-chars'
                  value={fields.characters}
                  onChange={(e) => onChange('characters', e.target.value)}
                  className='font-mono-tabular bg-[var(--bg-surface)] text-right'
                />
              </div>
            )}
          </div>
        )}
      </div>

      <Collapsible
        open={formulaExtrasOpen}
        onOpenChange={onFormulaExtrasOpenChange}
      >
        <CollapsibleTrigger asChild>
          <button
            type='button'
            className='flex w-full items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3 py-2 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]'
          >
            <span>公式扩展参数 (req.* / custom.*)</span>
            <ChevronDown
              className={cn(
                'size-3.5 transition-transform',
                formulaExtrasOpen && 'rotate-180'
              )}
            />
          </button>
        </CollapsibleTrigger>
        <CollapsibleContent className='mt-2 space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-3'>
          <div className='grid gap-1'>
            <Label htmlFor='sim-req-metrics' className='text-[11.5px]'>
              请求指标（key=value 逗号分隔）
            </Label>
            <Input
              id='sim-req-metrics'
              className='font-mono-tabular bg-[var(--bg-surface)] text-[12px]'
              value={fields.reqMetricsText}
              onChange={(e) => onChange('reqMetricsText', e.target.value)}
              placeholder='例如 megapixels=2, steps=25'
            />
          </div>
          <div className='grid gap-1'>
            <Label htmlFor='sim-custom-metrics' className='text-[11.5px]'>
              自定义提取指标（custom.*，key=value 逗号分隔）
            </Label>
            <Input
              id='sim-custom-metrics'
              className='font-mono-tabular bg-[var(--bg-surface)] text-[12px]'
              value={fields.customMetricsText}
              onChange={(e) => onChange('customMetricsText', e.target.value)}
              placeholder='例如 compute_seconds=4, priority_weight=2'
            />
          </div>
        </CollapsibleContent>
      </Collapsible>
    </>
  )
}
