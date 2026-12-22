import { type Dimension } from '@gateway/ai/values'
import { ChevronDown, Plus, Trash2 } from 'lucide-react'
import { type PricingOperation } from '@/api/pricing'
import { dimensionUnitLabel } from '@/lib/pricing'
import { Button } from '@/components/ui/button'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import {
  EXTRA_SIMPLE_DIMENSIONS,
  type ExtraRateRow,
} from './pricing-formula-helpers'

export type CliffRow = {
  id: string
  minDriver: string
  input: string
  output: string
  cacheRead: string
  reasoning: string
}

type Props = {
  operation: PricingOperation
  currency: string
  symbol: string
  textInput: string
  textOutput: string
  textCacheRead: string
  textCacheWrite5m: string
  textCacheWrite1h: string
  textReasoning: string
  searchUnitRate: string
  minCharge: string
  maxCharge: string
  advancedOpen: boolean
  cliffEnabled: boolean
  cliffRows: readonly CliffRow[]
  extraRates: readonly ExtraRateRow[]
  onChangeField: (
    field:
      | 'textInput'
      | 'textOutput'
      | 'textCacheRead'
      | 'textCacheWrite5m'
      | 'textCacheWrite1h'
      | 'textReasoning'
      | 'searchUnitRate'
      | 'minCharge'
      | 'maxCharge',
    value: string
  ) => void
  onAdvancedOpenChange: (open: boolean) => void
  onCliffEnabledChange: (enabled: boolean) => void
  onUpdateCliffRow: (id: string, patch: Partial<Omit<CliffRow, 'id'>>) => void
  onAddCliffRow: () => void
  onRemoveCliffRow: (id: string) => void
  onAddExtraRate: () => void
  onUpdateExtraRate: (
    id: string,
    patch: Partial<Omit<ExtraRateRow, 'id'>>
  ) => void
  onRemoveExtraRate: (id: string) => void
}

export function PricingVersionTextFields({
  operation,
  currency,
  symbol,
  textInput,
  textOutput,
  textCacheRead,
  textCacheWrite5m,
  textCacheWrite1h,
  textReasoning,
  searchUnitRate,
  minCharge,
  maxCharge,
  advancedOpen,
  cliffEnabled,
  cliffRows,
  extraRates,
  onChangeField,
  onAdvancedOpenChange,
  onCliffEnabledChange,
  onUpdateCliffRow,
  onAddCliffRow,
  onRemoveCliffRow,
  onAddExtraRate,
  onUpdateExtraRate,
  onRemoveExtraRate,
}: Props) {
  return (
    <div className='space-y-4'>
      <div className='space-y-3 rounded-md border p-3'>
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <p className='text-xs font-semibold'>
            文本 / 通用核心费率（{currency} {symbol} / 1M tokens）
          </p>
          <Button
            type='button'
            size='sm'
            variant='outline'
            className='h-7 px-2 text-xs'
            onClick={onAddExtraRate}
          >
            <Plus className='size-3.5' /> 添加计费项
          </Button>
        </div>
        <div className='grid gap-3 sm:grid-cols-3'>
          <div className='grid gap-1'>
            <Label htmlFor='pv-in'>输入单价（{symbol} / 1M）</Label>
            <Input
              id='pv-in'
              value={textInput}
              onChange={(e) => onChangeField('textInput', e.target.value)}
              placeholder='例如 2.00'
            />
          </div>
          <div className='grid gap-1'>
            <Label htmlFor='pv-out'>输出单价（{symbol} / 1M）</Label>
            <Input
              id='pv-out'
              value={textOutput}
              onChange={(e) => onChangeField('textOutput', e.target.value)}
              placeholder='例如 8.00'
            />
          </div>
          <div className='grid gap-1'>
            <Label htmlFor='pv-cache-read'>
              缓存命中（{symbol} / 1M，可选）
            </Label>
            <Input
              id='pv-cache-read'
              value={textCacheRead}
              onChange={(e) => onChangeField('textCacheRead', e.target.value)}
              placeholder='例如 0.50'
            />
          </div>
        </div>
        {operation === 'rerank' && (
          <div className='grid gap-1 sm:w-1/3'>
            <Label htmlFor='pv-search-unit'>
              检索单元单价（{symbol} / 次）
            </Label>
            <Input
              id='pv-search-unit'
              value={searchUnitRate}
              onChange={(e) => onChangeField('searchUnitRate', e.target.value)}
              placeholder='例如 0.002'
            />
          </div>
        )}
        {extraRates.length > 0 && (
          <div className='space-y-2 border-t pt-2.5'>
            <p className='text-xs font-medium text-muted-foreground'>
              按需扩展计费项
            </p>
            {extraRates.map((row) => (
              <div
                key={row.id}
                className='grid items-end gap-2 sm:grid-cols-12'
              >
                <div className='grid gap-1 sm:col-span-6'>
                  <Label className='text-xs'>计费维度</Label>
                  <Select
                    value={row.dimension}
                    onValueChange={(value) =>
                      onUpdateExtraRate(row.id, {
                        dimension: value as Dimension,
                      })
                    }
                  >
                    <SelectTrigger
                      className='text-xs'
                      aria-label='扩展计费维度'
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {EXTRA_SIMPLE_DIMENSIONS.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value}>
                          {opt.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className='grid gap-1 sm:col-span-5'>
                  <Label className='text-xs'>
                    单价（{symbol} / {dimensionUnitLabel(row.dimension)}）
                  </Label>
                  <Input
                    aria-label='扩展计费单价'
                    value={row.rate}
                    onChange={(e) =>
                      onUpdateExtraRate(row.id, { rate: e.target.value })
                    }
                    placeholder='例如 0.01'
                  />
                </div>
                <div className='flex justify-end sm:col-span-1'>
                  <Button
                    type='button'
                    size='icon'
                    variant='ghost'
                    aria-label='删除计费项'
                    onClick={() => onRemoveExtraRate(row.id)}
                  >
                    <Trash2 className='size-4 text-destructive' />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <Collapsible open={advancedOpen} onOpenChange={onAdvancedOpenChange}>
        <CollapsibleTrigger asChild>
          <Button
            type='button'
            variant='outline'
            size='sm'
            className='w-full justify-between'
          >
            <span>
              高级配置（缓存写入、思考 Token、长上下文阶梯、保底/封顶）
            </span>
            <ChevronDown
              className={`size-4 transition-transform ${advancedOpen ? 'rotate-180' : ''}`}
            />
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className='mt-3 space-y-4 rounded-md border p-3'>
          <div className='grid gap-3 sm:grid-cols-3'>
            <div className='grid gap-1'>
              <Label htmlFor='pv-cw5m'>5m 缓存写入（{symbol} / 1M）</Label>
              <Input
                id='pv-cw5m'
                value={textCacheWrite5m}
                onChange={(e) =>
                  onChangeField('textCacheWrite5m', e.target.value)
                }
                placeholder='可选'
              />
            </div>
            <div className='grid gap-1'>
              <Label htmlFor='pv-cw1h'>1h 缓存写入（{symbol} / 1M）</Label>
              <Input
                id='pv-cw1h'
                value={textCacheWrite1h}
                onChange={(e) =>
                  onChangeField('textCacheWrite1h', e.target.value)
                }
                placeholder='可选'
              />
            </div>
            <div className='grid gap-1'>
              <Label htmlFor='pv-reasoning'>
                思考 Token 独立价（{symbol} / 1M）
              </Label>
              <Input
                id='pv-reasoning'
                value={textReasoning}
                onChange={(e) => onChangeField('textReasoning', e.target.value)}
                placeholder='可选'
              />
            </div>
          </div>

          <div className='space-y-2 border-t pt-3'>
            <div className='flex items-center justify-between'>
              <div>
                <Label htmlFor='pv-cliff-toggle'>
                  长上下文阶梯价（cliff，按输入 Token 分档）
                </Label>
                <p className='text-xs text-muted-foreground'>
                  例如 0 起标准价，超过 128,000 / 200,000 Token 自动切入高档单价
                </p>
              </div>
              <Switch
                id='pv-cliff-toggle'
                checked={cliffEnabled}
                onCheckedChange={onCliffEnabledChange}
              />
            </div>
            {cliffEnabled && (
              <div className='space-y-2'>
                {cliffRows.map((row, idx) => (
                  <div
                    key={row.id}
                    className='grid items-end gap-2 sm:grid-cols-12'
                  >
                    <div className='grid gap-1 sm:col-span-2'>
                      <Label className='text-xs'>起始阈值</Label>
                      <Input
                        value={idx === 0 ? '0' : row.minDriver}
                        disabled={idx === 0}
                        onChange={(e) =>
                          onUpdateCliffRow(row.id, {
                            minDriver: e.target.value,
                          })
                        }
                        placeholder='128000'
                      />
                    </div>
                    <div className='grid gap-1 sm:col-span-3'>
                      <Label className='text-xs'>输入 / 1M</Label>
                      <Input
                        value={row.input}
                        onChange={(e) =>
                          onUpdateCliffRow(row.id, { input: e.target.value })
                        }
                        placeholder='2.00'
                      />
                    </div>
                    <div className='grid gap-1 sm:col-span-3'>
                      <Label className='text-xs'>输出 / 1M</Label>
                      <Input
                        value={row.output}
                        onChange={(e) =>
                          onUpdateCliffRow(row.id, { output: e.target.value })
                        }
                        placeholder='8.00'
                      />
                    </div>
                    <div className='grid gap-1 sm:col-span-3'>
                      <Label className='text-xs'>缓存命中 / 1M</Label>
                      <Input
                        value={row.cacheRead}
                        onChange={(e) =>
                          onUpdateCliffRow(row.id, {
                            cacheRead: e.target.value,
                          })
                        }
                        placeholder='可选'
                      />
                    </div>
                    <div className='flex justify-end sm:col-span-1'>
                      {idx > 0 && (
                        <Button
                          type='button'
                          size='icon'
                          variant='ghost'
                          aria-label='删除阶梯档位'
                          onClick={() => onRemoveCliffRow(row.id)}
                        >
                          <Trash2 className='size-4 text-destructive' />
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
                <Button
                  type='button'
                  size='sm'
                  variant='outline'
                  onClick={onAddCliffRow}
                >
                  <Plus className='size-3.5' /> 添加阶梯档位
                </Button>
              </div>
            )}
          </div>

          <div className='grid gap-3 border-t pt-3 sm:grid-cols-2'>
            <div className='grid gap-1'>
              <Label htmlFor='pv-min-charge'>
                单笔最低扣费（{currency}，可选）
              </Label>
              <Input
                id='pv-min-charge'
                value={minCharge}
                onChange={(e) => onChangeField('minCharge', e.target.value)}
                placeholder='例如 0.001'
              />
            </div>
            <div className='grid gap-1'>
              <Label htmlFor='pv-max-charge'>
                单笔最高封顶（{currency}，可选）
              </Label>
              <Input
                id='pv-max-charge'
                value={maxCharge}
                onChange={(e) => onChangeField('maxCharge', e.target.value)}
                placeholder='例如 5.00'
              />
            </div>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}
