import { cn } from '@gateway/console-ui/lib/utils'
import { Button } from '@gateway/console-ui/ui/button'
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
import { Switch } from '@gateway/console-ui/ui/switch'
import { ChevronDown, Plus, Trash2 } from 'lucide-react'
import {
  nextFormulaRowId,
  type CustomExtractorRow,
  type FormulaFormState,
} from './pricing-formula-helpers'

export function PricingFormulaAdvancedSection({
  symbol,
  state,
  extrasOpen,
  onExtrasOpenChange,
  onChange,
}: {
  symbol: string
  state: FormulaFormState
  extrasOpen: boolean
  onExtrasOpenChange: (open: boolean) => void
  onChange: (patch: Partial<FormulaFormState>) => void
}) {
  function updateExtractor(
    id: string,
    patch: Partial<Omit<CustomExtractorRow, 'id'>>
  ) {
    onChange({
      customExtractors: state.customExtractors.map((row) =>
        row.id === id ? { ...row, ...patch } : row
      ),
    })
  }

  return (
    <Collapsible open={extrasOpen} onOpenChange={onExtrasOpenChange}>
      <div className='rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-4'>
        <CollapsibleTrigger asChild>
          <button
            type='button'
            className='flex w-full items-center justify-between gap-2 text-left'
          >
            <span className='text-[13px] font-semibold text-[var(--text-primary)]'>
              高级计费选项
            </span>
            <span className='flex items-center gap-1.5 text-[11.5px] text-[var(--text-muted)]'>
              <span>自定义提取器 custom.* · 预扣 · 异步校准 · 展示价</span>
              <ChevronDown
                className={cn(
                  'size-4 transition-transform',
                  extrasOpen && 'rotate-180'
                )}
              />
            </span>
          </button>
        </CollapsibleTrigger>

        <CollapsibleContent className='mt-4 space-y-4'>
          <div className='space-y-2.5'>
            <div className='flex flex-wrap items-center justify-between gap-2'>
              <div>
                <p className='text-[12px] font-semibold text-[var(--text-primary)]'>
                  自定义计量提取器（custom.*）
                </p>
                <p className='text-[11.5px] text-[var(--text-muted)]'>
                  从请求体或响应体 JSON 路径提取任意数值并在公式中以{' '}
                  <code className='font-mono-tabular'>custom.变量名</code>{' '}
                  引用。
                </p>
              </div>
              <Button
                type='button'
                size='sm'
                variant='outline'
                className='bg-[var(--bg-surface)]'
                onClick={() =>
                  onChange({
                    customExtractors: [
                      ...state.customExtractors,
                      {
                        id: nextFormulaRowId('ext'),
                        name: '',
                        source: 'response',
                        path: '',
                        defaultValue: '0',
                        ceiling: '10',
                      },
                    ],
                  })
                }
              >
                <Plus className='size-3.5' /> 添加提取器
              </Button>
            </div>

            {state.customExtractors.map((row) => (
              <div
                key={row.id}
                className='space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3'
              >
                <div className='grid grid-cols-1 items-end gap-2.5 sm:grid-cols-[1.25fr_0.95fr_1.8fr_auto]'>
                  <div className='grid gap-1'>
                    <Label className='text-[11px] text-[var(--text-muted)]'>
                      变量名 (custom.*)
                    </Label>
                    <Input
                      aria-label='提取器变量名'
                      value={row.name}
                      onChange={(e) =>
                        updateExtractor(row.id, { name: e.target.value })
                      }
                      placeholder='compute_sec'
                      className='font-mono-tabular text-[12px]'
                    />
                  </div>
                  <div className='grid gap-1'>
                    <Label className='text-[11px] text-[var(--text-muted)]'>
                      来源
                    </Label>
                    <Select
                      value={row.source}
                      onValueChange={(v) =>
                        updateExtractor(row.id, {
                          source: v as 'request' | 'response',
                        })
                      }
                    >
                      <SelectTrigger
                        className='w-full min-w-0 text-[12px]'
                        aria-label='提取器来源'
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value='request'>
                          请求体 (request)
                        </SelectItem>
                        <SelectItem value='response'>
                          响应体 (response)
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className='grid gap-1'>
                    <Label className='text-[11px] text-[var(--text-muted)]'>
                      JSON 路径
                    </Label>
                    <Input
                      aria-label='提取器 JSON 路径'
                      value={row.path}
                      onChange={(e) =>
                        updateExtractor(row.id, { path: e.target.value })
                      }
                      placeholder='usage.compute_seconds'
                      className='font-mono-tabular text-[12px]'
                    />
                  </div>
                  <Button
                    type='button'
                    size='icon'
                    variant='ghost'
                    className='hover-danger-bg text-[var(--status-danger)] hover:text-[var(--status-danger)]'
                    aria-label='删除提取器'
                    onClick={() =>
                      onChange({
                        customExtractors: state.customExtractors.filter(
                          (item) => item.id !== row.id
                        ),
                      })
                    }
                  >
                    <Trash2 className='size-4' />
                  </Button>
                </div>
                <div className='grid grid-cols-2 gap-2.5'>
                  <div className='grid gap-1'>
                    <Label className='text-[11px] text-[var(--text-muted)]'>
                      默认值
                    </Label>
                    <Input
                      aria-label='提取器默认值'
                      value={row.defaultValue}
                      onChange={(e) =>
                        updateExtractor(row.id, {
                          defaultValue: e.target.value,
                        })
                      }
                      placeholder='0'
                      className='font-mono-tabular text-[12px]'
                    />
                  </div>
                  <div className='grid gap-1'>
                    <Label className='text-[11px] text-[var(--text-muted)]'>
                      预扣上限{row.source === 'response' ? ' *' : ''}
                    </Label>
                    <Input
                      aria-label='提取器预扣上限'
                      value={row.ceiling}
                      onChange={(e) =>
                        updateExtractor(row.id, { ceiling: e.target.value })
                      }
                      placeholder={row.source === 'response' ? '必填' : '可选'}
                      className='font-mono-tabular text-[12px]'
                    />
                  </div>
                </div>
              </div>
            ))}
          </div>

          <div className='grid gap-1.5 border-t border-[var(--border-subtle)] pt-3.5'>
            <Label
              htmlFor='pv-formula-reserve'
              className='text-[11.5px] font-medium text-[var(--text-secondary)]'
            >
              显式预扣表达式（reserve_expr，可选，留空由引擎自动计算区间上界）
            </Label>
            <Input
              id='pv-formula-reserve'
              className='font-mono-tabular bg-[var(--bg-surface)] text-[12px]'
              value={state.reserveExpr}
              onChange={(e) => onChange({ reserveExpr: e.target.value })}
              placeholder='留空即可自动推导安全预扣上限'
            />
          </div>

          <div className='grid gap-3 border-t border-[var(--border-subtle)] pt-3.5 sm:grid-cols-3'>
            <div className='grid gap-1'>
              <Label
                htmlFor='pv-disp-prompt'
                className='text-[11.5px] text-[var(--text-muted)]'
              >
                /v1/models 输入展示价（{symbol}/1M）
              </Label>
              <Input
                id='pv-disp-prompt'
                value={state.displayPrompt}
                onChange={(e) => onChange({ displayPrompt: e.target.value })}
                placeholder='留空自动探测'
                className='font-mono-tabular bg-[var(--bg-surface)] text-[12px]'
              />
            </div>
            <div className='grid gap-1'>
              <Label
                htmlFor='pv-disp-completion'
                className='text-[11.5px] text-[var(--text-muted)]'
              >
                /v1/models 输出展示价（{symbol}/1M）
              </Label>
              <Input
                id='pv-disp-completion'
                value={state.displayCompletion}
                onChange={(e) =>
                  onChange({ displayCompletion: e.target.value })
                }
                placeholder='留空自动探测'
                className='font-mono-tabular bg-[var(--bg-surface)] text-[12px]'
              />
            </div>
            <div className='grid gap-1'>
              <Label
                htmlFor='pv-disp-unit'
                className='text-[11.5px] text-[var(--text-muted)]'
              >
                展示单位说明（可选）
              </Label>
              <Input
                id='pv-disp-unit'
                value={state.displayUnitLabel}
                onChange={(e) => onChange({ displayUnitLabel: e.target.value })}
                placeholder='例如 每百万像素'
                className='bg-[var(--bg-surface)] text-[12px]'
              />
            </div>
          </div>

          <div className='flex items-center justify-between gap-4 border-t border-[var(--border-subtle)] pt-3.5'>
            <div>
              <Label
                htmlFor='pv-formula-async-cal'
                className='text-[12.5px] font-semibold text-[var(--text-primary)]'
              >
                异步任务完成按实校准（async_calibrate）
              </Label>
              <p className='mt-0.5 text-[11.5px] text-[var(--text-muted)]'>
                异步任务（如视频生成）进入 SUCCEEDED
                时，按最终实测参数自动多退少补。
              </p>
            </div>
            <Switch
              id='pv-formula-async-cal'
              checked={state.asyncCalibrate}
              onCheckedChange={(checked) =>
                onChange({ asyncCalibrate: checked })
              }
            />
          </div>
        </CollapsibleContent>
      </div>
    </Collapsible>
  )
}
