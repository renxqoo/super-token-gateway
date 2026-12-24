import { useState } from 'react'
import { type PricingSide } from '@gateway/kernel'
import { AlertTriangle, ChevronDown, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { type PricingOperation } from '@/api/pricing'
import { type CurrencyRegistry } from '@/lib/money'
import { operationLabel, operationModality } from '@/lib/pricing'
import { cn } from '@/lib/utils'
import { Alert, AlertDescription } from '@/components/ui/alert'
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
import { Textarea } from '@/components/ui/textarea'
import { PricingFormulaAiHelper } from './pricing-formula-ai-helper'
import {
  buildFormulaSpecFromForm,
  detectFormulaOperationMismatch,
  FORMULA_RECIPES,
  FORMULA_VARIABLE_GROUPS,
  nextFormulaRowId,
  type CustomExtractorRow,
  type FormulaFormState,
} from './pricing-formula-helpers'
import { PricingFormulaPreviewBox } from './pricing-formula-preview-box'
import { FORMULA_SYNTAX_RULES } from './pricing-formula-prompt'

type Props = {
  modelId: string
  operation: PricingOperation
  side: PricingSide
  currency: string
  symbol: string
  registry: CurrencyRegistry
  state: FormulaFormState
  onChange: (patch: Partial<FormulaFormState>) => void
  onOperationChange: (operation: PricingOperation) => void
}

export function PricingFormulaEditor({
  modelId,
  operation,
  side,
  currency,
  symbol,
  registry,
  state,
  onChange,
  onOperationChange,
}: Props) {
  const [varsOpen, setVarsOpen] = useState(false)
  const [extrasOpen, setExtrasOpen] = useState(() =>
    Boolean(
      state.customExtractors.length > 0 ||
      state.reserveExpr.trim() ||
      state.displayPrompt.trim() ||
      state.displayCompletion.trim()
    )
  )

  function insertToken(token: string) {
    const trimmed = state.expr.trimEnd()
    const sep =
      trimmed.length === 0 || /[+\-*/(,;\s]$/.test(trimmed) ? '' : ' + '
    onChange({ expr: `${trimmed}${sep}${token}` })
  }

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

  const previewKey = JSON.stringify([
    'formula',
    modelId,
    operation,
    side,
    currency,
    state.expr,
    state.reserveExpr,
    state.asyncCalibrate,
    state.displayPrompt,
    state.displayCompletion,
    state.customExtractors,
  ])

  const opMismatch = detectFormulaOperationMismatch(state.expr, operation)
  const lineCount = Math.max(5, state.expr.split('\n').length)

  return (
    <div className='grid min-w-0 grid-cols-1 items-start gap-6 lg:grid-cols-[1.22fr_1fr]'>
      <div className='min-w-0 space-y-3.5'>
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <h3 className='text-[14px] font-semibold text-[var(--text-primary)]'>
            V11 定价公式 IDE
          </h3>
          <PricingFormulaAiHelper
            operation={operation}
            side={side}
            currency={currency}
            symbol={symbol}
            currentExpr={state.expr}
          />
        </div>

        <div className='flex flex-wrap gap-1.5'>
          {FORMULA_RECIPES.map((recipe) => {
            const isActive = state.expr.trim() === recipe.expr.trim()
            return (
              <button
                key={recipe.id}
                type='button'
                title={recipe.description}
                onClick={() => {
                  if (
                    recipe.customExtractors &&
                    recipe.customExtractors.length > 0
                  ) {
                    setExtrasOpen(true)
                  }
                  onChange({
                    expr: recipe.expr,
                    asyncCalibrate: Boolean(recipe.asyncCalibrate),
                    ...(recipe.customExtractors
                      ? {
                          customExtractors: recipe.customExtractors.map(
                            (ext) => ({
                              ...ext,
                              id: nextFormulaRowId('ext'),
                            })
                          ),
                        }
                      : {}),
                  })
                  if (recipe.recommendedOperation) {
                    const recMod = operationModality(
                      recipe.recommendedOperation
                    )
                    const curMod = operationModality(operation)
                    if (recMod !== curMod) {
                      onOperationChange(recipe.recommendedOperation)
                      toast.info(
                        `已自动将适用操作切换为「${operationLabel(recipe.recommendedOperation)}」以匹配模板`
                      )
                    }
                  }
                }}
                className={cn(
                  'rounded-lg border px-2 py-1 text-[11.5px] whitespace-nowrap transition-colors',
                  isActive
                    ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] font-semibold text-[var(--brand-on-soft)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-subtle)] hover:text-[var(--text-primary)]'
                )}
              >
                {recipe.label}
              </button>
            )
          })}
        </div>

        {opMismatch && (
          <Alert className='border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] text-[var(--status-warning)]'>
            <AlertTriangle className='size-4 text-[var(--status-warning)]' />
            <AlertDescription className='flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--status-warning)]'>
              <span>{opMismatch.reason}</span>
              <Button
                type='button'
                size='sm'
                variant='outline'
                className='h-7 shrink-0 bg-[var(--bg-surface)] px-2.5 text-[12px]'
                onClick={() => onOperationChange(opMismatch.expected)}
              >
                切换为 {opMismatch.label}
              </Button>
            </AlertDescription>
          </Alert>
        )}

        <div className='space-y-1.5'>
          <Label
            htmlFor='pv-formula-expr'
            className='text-[12px] font-semibold text-[var(--text-secondary)]'
          >
            定价公式表达式（单位：{currency} {symbol}，精确有理数求值）
          </Label>
          <div className='overflow-hidden rounded-xl border border-[#1f2937] bg-[var(--bg-code)]'>
            <div className='flex items-center justify-between border-b border-white/10 px-4 py-2 text-[11.5px] text-[#9ca3af]'>
              <span className='font-mono-tabular'>
                formula.v11 · BigInt Rational DSL
              </span>
              <span className='font-mono-tabular text-[#34d399]'>
                ● 单位 {currency} ({symbol})
              </span>
            </div>
            <div className='flex items-stretch'>
              <div
                aria-hidden='true'
                className='font-mono-tabular flex w-9 shrink-0 flex-col border-r border-white/10 py-3 pr-2 text-right text-[12px] leading-[1.65] text-[#6b7280] select-none'
              >
                {Array.from({ length: lineCount }, (_, idx) => (
                  <span key={idx}>{idx + 1}</span>
                ))}
              </div>
              <Textarea
                id='pv-formula-expr'
                rows={Math.min(10, lineCount)}
                className='font-mono-tabular min-h-[112px] flex-1 resize-y rounded-none border-0 bg-transparent px-3.5 py-3 text-[12.5px] leading-[1.65] text-[#e5e7eb] placeholder:text-[#6b7280] focus-visible:border-0 focus-visible:ring-0'
                value={state.expr}
                onChange={(e) => onChange({ expr: e.target.value })}
                placeholder='例如: input_tokens / 1e6 * 2.0 + output_tokens / 1e6 * 8.0'
                spellCheck={false}
              />
            </div>
          </div>
          <p className='text-[11.5px] text-[var(--text-muted)]'>
            支持多行局部变量赋值（如{' '}
            <code className='font-mono-tabular'>base = 0.01; base + ...</code>
            ），最后一行返回本次调用应收金额（{currency}
            ）。服务端采用 BigInt 精确有理数求值并自动推导预扣上限。
          </p>
        </div>

        <Collapsible open={varsOpen} onOpenChange={setVarsOpen}>
          <div className='flex flex-wrap items-center gap-1.5'>
            <span className='text-[11.5px] font-medium text-[var(--text-muted)]'>
              插入变量：
            </span>
            {FORMULA_VARIABLE_GROUPS.map((group) => (
              <button
                key={group.title}
                type='button'
                onClick={() => setVarsOpen(true)}
                className='font-mono-tabular rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-2 py-0.5 text-[11.5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-muted)] hover:text-[var(--text-primary)]'
              >
                {group.title.split('（')[0]}
              </button>
            ))}
            <CollapsibleTrigger asChild>
              <Button
                type='button'
                size='sm'
                variant='ghost'
                className='h-6 px-2 text-[11.5px] text-[var(--brand-text)]'
              >
                <span>{varsOpen ? '收起速查' : '展开速查'}</span>
                <ChevronDown
                  className={cn(
                    'ml-0.5 size-3 transition-transform',
                    varsOpen && 'rotate-180'
                  )}
                />
              </Button>
            </CollapsibleTrigger>
          </div>
          <CollapsibleContent className='mt-2.5 space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-3'>
            <div className='space-y-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5'>
              <p className='text-[11.5px] font-semibold text-[var(--text-primary)]'>
                语法规范速查
              </p>
              <ul className='list-disc space-y-0.5 pl-4 text-[11.5px] text-[var(--text-muted)]'>
                {FORMULA_SYNTAX_RULES.map((rule, idx) => (
                  <li key={idx}>{rule}</li>
                ))}
              </ul>
            </div>
            {FORMULA_VARIABLE_GROUPS.map((group) => (
              <div key={group.title} className='space-y-1'>
                <p className='text-[11.5px] font-medium text-[var(--text-muted)]'>
                  {group.title}
                </p>
                <div className='flex flex-wrap gap-1.5'>
                  {group.items.map((item) => (
                    <Button
                      key={item.token}
                      type='button'
                      size='sm'
                      variant='outline'
                      className='font-mono-tabular h-6 bg-[var(--bg-surface)] px-2 text-[11px]'
                      title={item.hint}
                      onClick={() => insertToken(item.token)}
                    >
                      {item.token}
                    </Button>
                  ))}
                </div>
              </div>
            ))}
          </CollapsibleContent>
        </Collapsible>

        <Collapsible open={extrasOpen} onOpenChange={setExtrasOpen}>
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
                          placeholder={
                            row.source === 'response' ? '必填' : '可选'
                          }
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
                    onChange={(e) =>
                      onChange({ displayPrompt: e.target.value })
                    }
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
                    onChange={(e) =>
                      onChange({ displayUnitLabel: e.target.value })
                    }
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
      </div>

      <PricingFormulaPreviewBox
        modelId={modelId}
        operation={operation}
        side={side}
        currency={currency}
        registry={registry}
        buildFormulaSpec={() => buildFormulaSpecFromForm(state)}
        previewKey={previewKey}
      />
    </div>
  )
}
