import { type Dimension } from '@gateway/ai/values'
import { Plus, Trash2 } from 'lucide-react'
import { type PricingOperation } from '@/api/pricing'
import { dimensionUnitLabel } from '@/lib/pricing'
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

export type ImageMatrixRow = {
  id: string
  size: string
  imageSizeTier: string
  quality: string
  background: string
  rate: string
}

export type MediaMatrixRow = {
  id: string
  resolution: string
  hasAudio: 'any' | 'true' | 'false'
  aspectRatio: string
  voice: string
  rate: string
}

function mediaDimensionOptions(
  op: PricingOperation
): readonly { value: Dimension; label: string }[] {
  if (op === 'videos') {
    return [
      { value: 'video_seconds', label: '按秒计费 (video_seconds)' },
      { value: 'video_ms', label: '按毫秒计费 (video_ms)' },
      {
        value: 'video_input_tokens',
        label: '按输入 Token (video_input_tokens)',
      },
    ]
  }
  if (op === 'speech') {
    return [
      { value: 'characters', label: '按百万字符 (characters)' },
      { value: 'audio_seconds', label: '按秒计费 (audio_seconds)' },
      { value: 'audio_ms', label: '按毫秒计费 (audio_ms)' },
    ]
  }
  if (op === 'music') {
    return [
      { value: 'audio_seconds', label: '按秒计费 (audio_seconds)' },
      { value: 'music_ms', label: '按毫秒计费 (music_ms)' },
    ]
  }
  return [
    { value: 'audio_seconds', label: '按秒计费 (audio_seconds)' },
    { value: 'audio_ms', label: '按毫秒计费 (audio_ms)' },
    { value: 'audio_input_tokens', label: '按音频 Token (audio_input_tokens)' },
  ]
}

export function PricingVersionImageFields({
  symbol,
  imageBillingMode,
  imageBaseRate,
  imageInputTokenRate,
  imageOutputTokenRate,
  imageMatrix,
  onBillingModeChange,
  onBaseRateChange,
  onInputTokenRateChange,
  onOutputTokenRateChange,
  onAddRow,
  onUpdateRow,
  onRemoveRow,
}: {
  symbol: string
  imageBillingMode: 'per_image' | 'image_tokens'
  imageBaseRate: string
  imageInputTokenRate: string
  imageOutputTokenRate: string
  imageMatrix: readonly ImageMatrixRow[]
  onBillingModeChange: (mode: 'per_image' | 'image_tokens') => void
  onBaseRateChange: (val: string) => void
  onInputTokenRateChange: (val: string) => void
  onOutputTokenRateChange: (val: string) => void
  onAddRow: () => void
  onUpdateRow: (id: string, patch: Partial<Omit<ImageMatrixRow, 'id'>>) => void
  onRemoveRow: (id: string) => void
}) {
  return (
    <div className='space-y-4 rounded-md border p-3'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <p className='text-xs font-semibold'>图片计费配置</p>
        <div className='flex gap-2'>
          <Button
            type='button'
            size='sm'
            variant={imageBillingMode === 'per_image' ? 'default' : 'outline'}
            onClick={() => onBillingModeChange('per_image')}
          >
            按张计费 (images)
          </Button>
          <Button
            type='button'
            size='sm'
            variant={
              imageBillingMode === 'image_tokens' ? 'default' : 'outline'
            }
            onClick={() => onBillingModeChange('image_tokens')}
          >
            按图像 Token 计费
          </Button>
        </div>
      </div>

      {imageBillingMode === 'per_image' ? (
        <div className='grid gap-1 sm:w-1/2'>
          <Label htmlFor='pv-img-base'>
            默认单张价格（{symbol} / 张，可选）
          </Label>
          <Input
            id='pv-img-base'
            value={imageBaseRate}
            onChange={(e) => onBaseRateChange(e.target.value)}
            placeholder='例如 0.20'
          />
        </div>
      ) : (
        <div className='grid gap-3 sm:grid-cols-2'>
          <div className='grid gap-1'>
            <Label htmlFor='pv-img-in-tok'>
              图像输入 Token（{symbol} / 1M）
            </Label>
            <Input
              id='pv-img-in-tok'
              value={imageInputTokenRate}
              onChange={(e) => onInputTokenRateChange(e.target.value)}
              placeholder='例如 10.00'
            />
          </div>
          <div className='grid gap-1'>
            <Label htmlFor='pv-img-out-tok'>
              图像输出 Token（{symbol} / 1M）
            </Label>
            <Input
              id='pv-img-out-tok'
              value={imageOutputTokenRate}
              onChange={(e) => onOutputTokenRateChange(e.target.value)}
              placeholder='例如 40.00'
            />
          </div>
        </div>
      )}

      <div className='space-y-2 border-t pt-3'>
        <div className='flex items-center justify-between'>
          <Label className='text-xs font-semibold'>
            尺寸 / 画质 / 背景属性矩阵（matrix）
          </Label>
          <Button type='button' size='sm' variant='outline' onClick={onAddRow}>
            <Plus className='size-3.5' /> 添加矩阵行
          </Button>
        </div>
        {imageMatrix.map((row) => (
          <div key={row.id} className='grid items-end gap-2 sm:grid-cols-12'>
            <div className='grid gap-1 sm:col-span-3'>
              <Label className='text-xs'>size</Label>
              <Input
                value={row.size}
                onChange={(e) => onUpdateRow(row.id, { size: e.target.value })}
                placeholder='1024x1024'
              />
            </div>
            <div className='grid gap-1 sm:col-span-2'>
              <Label className='text-xs'>size_tier</Label>
              <Input
                value={row.imageSizeTier}
                onChange={(e) =>
                  onUpdateRow(row.id, { imageSizeTier: e.target.value })
                }
                placeholder='1K/2K/4K'
              />
            </div>
            <div className='grid gap-1 sm:col-span-2'>
              <Label className='text-xs'>quality</Label>
              <Input
                value={row.quality}
                onChange={(e) =>
                  onUpdateRow(row.id, { quality: e.target.value })
                }
                placeholder='high'
              />
            </div>
            <div className='grid gap-1 sm:col-span-2'>
              <Label className='text-xs'>background</Label>
              <Input
                value={row.background}
                onChange={(e) =>
                  onUpdateRow(row.id, { background: e.target.value })
                }
                placeholder='opaque'
              />
            </div>
            <div className='grid gap-1 sm:col-span-2'>
              <Label className='text-xs'>
                单价({symbol}/{imageBillingMode === 'per_image' ? '张' : '1M'})
              </Label>
              <Input
                value={row.rate}
                onChange={(e) => onUpdateRow(row.id, { rate: e.target.value })}
                placeholder='0.20'
              />
            </div>
            <div className='flex justify-end sm:col-span-1'>
              <Button
                type='button'
                size='icon'
                variant='ghost'
                aria-label='删除矩阵行'
                onClick={() => onRemoveRow(row.id)}
              >
                <Trash2 className='size-4 text-destructive' />
              </Button>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

export function PricingVersionMediaFields({
  operation,
  symbol,
  mediaDim,
  mediaBaseRate,
  quantizerMinUnits,
  quantizerStep,
  mediaMatrix,
  onMediaDimChange,
  onMediaBaseRateChange,
  onQuantizerMinChange,
  onQuantizerStepChange,
  onAddRow,
  onUpdateRow,
  onRemoveRow,
}: {
  operation: PricingOperation
  symbol: string
  mediaDim: Dimension
  mediaBaseRate: string
  quantizerMinUnits: string
  quantizerStep: string
  mediaMatrix: readonly MediaMatrixRow[]
  onMediaDimChange: (dim: Dimension) => void
  onMediaBaseRateChange: (val: string) => void
  onQuantizerMinChange: (val: string) => void
  onQuantizerStepChange: (val: string) => void
  onAddRow: () => void
  onUpdateRow: (id: string, patch: Partial<Omit<MediaMatrixRow, 'id'>>) => void
  onRemoveRow: (id: string) => void
}) {
  return (
    <div className='space-y-4 rounded-md border p-3'>
      <div className='grid gap-3 sm:grid-cols-2'>
        <div className='grid gap-1.5'>
          <Label htmlFor='pv-media-dim'>计费维度</Label>
          <Select
            value={mediaDim}
            onValueChange={(value) => onMediaDimChange(value as Dimension)}
          >
            <SelectTrigger id='pv-media-dim'>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {mediaDimensionOptions(operation).map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className='grid gap-1.5'>
          <Label htmlFor='pv-media-rate'>
            默认单价（{symbol} / {dimensionUnitLabel(mediaDim)}）
          </Label>
          <Input
            id='pv-media-rate'
            value={mediaBaseRate}
            onChange={(e) => onMediaBaseRateChange(e.target.value)}
            placeholder='例如 1.50'
          />
        </div>
      </div>

      <div className='grid gap-3 border-t pt-3 sm:grid-cols-2'>
        <div className='grid gap-1'>
          <Label htmlFor='pv-q-min'>
            量化最小起算（min_units，可选，如 5）
          </Label>
          <Input
            id='pv-q-min'
            value={quantizerMinUnits}
            onChange={(e) => onQuantizerMinChange(e.target.value)}
            placeholder='例如 5'
          />
        </div>
        <div className='grid gap-1'>
          <Label htmlFor='pv-q-step'>量化计费步长（step，可选，如 1）</Label>
          <Input
            id='pv-q-step'
            value={quantizerStep}
            onChange={(e) => onQuantizerStepChange(e.target.value)}
            placeholder='例如 1'
          />
        </div>
      </div>

      <div className='space-y-2 border-t pt-3'>
        <div className='flex items-center justify-between'>
          <Label className='text-xs font-semibold'>
            分辨率 / 音频 / 画幅 / 音色属性矩阵（matrix）
          </Label>
          <Button type='button' size='sm' variant='outline' onClick={onAddRow}>
            <Plus className='size-3.5' /> 添加矩阵行
          </Button>
        </div>
        {mediaMatrix.map((row) => (
          <div key={row.id} className='grid items-end gap-2 sm:grid-cols-12'>
            <div className='grid gap-1 sm:col-span-2'>
              <Label className='text-xs'>resolution</Label>
              <Input
                value={row.resolution}
                onChange={(e) =>
                  onUpdateRow(row.id, { resolution: e.target.value })
                }
                placeholder='1080p'
              />
            </div>
            <div className='grid gap-1 sm:col-span-3'>
              <Label className='text-xs'>has_audio</Label>
              <Select
                value={row.hasAudio}
                onValueChange={(value) =>
                  onUpdateRow(row.id, {
                    hasAudio: value as 'any' | 'true' | 'false',
                  })
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value='any'>不限</SelectItem>
                  <SelectItem value='true'>带音频 (true)</SelectItem>
                  <SelectItem value='false'>无音频 (false)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className='grid gap-1 sm:col-span-2'>
              <Label className='text-xs'>aspect_ratio</Label>
              <Input
                value={row.aspectRatio}
                onChange={(e) =>
                  onUpdateRow(row.id, { aspectRatio: e.target.value })
                }
                placeholder='16:9'
              />
            </div>
            <div className='grid gap-1 sm:col-span-2'>
              <Label className='text-xs'>voice</Label>
              <Input
                value={row.voice}
                onChange={(e) => onUpdateRow(row.id, { voice: e.target.value })}
                placeholder='alloy'
              />
            </div>
            <div className='grid gap-1 sm:col-span-2'>
              <Label className='text-xs'>
                单价({symbol}/{dimensionUnitLabel(mediaDim)})
              </Label>
              <Input
                value={row.rate}
                onChange={(e) => onUpdateRow(row.id, { rate: e.target.value })}
                placeholder='1.50'
              />
            </div>
            <div className='flex justify-end sm:col-span-1'>
              <Button
                type='button'
                size='icon'
                variant='ghost'
                aria-label='删除矩阵行'
                onClick={() => onRemoveRow(row.id)}
              >
                <Trash2 className='size-4 text-destructive' />
              </Button>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
