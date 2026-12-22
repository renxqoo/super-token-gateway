import { useState } from 'react'
import { type PricingSide } from '@gateway/kernel'
import {
  AlertTriangle,
  ChevronDown,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react'
import { toast } from 'sonner'
import { type PricingOperation } from '@/api/pricing'
import { type CurrencyRegistry } from '@/lib/money'
import { operationLabel, operationModality } from '@/lib/pricing'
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

  return (
    <div className='min-w-0 space-y-4'>
      <div className='space-y-3 rounded-md border p-3'>
        <div className='space-y-1.5'>
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <div className='flex items-center gap-1.5 text-xs font-semibold'>
              <Sparkles className='size-3.5 text-primary' />
              <span>常用定价公式模板（一键填充）</span>
            </div>
            <PricingFormulaAiHelper
              operation={operation}
              side={side}
              currency={currency}
              symbol={symbol}
              currentExpr={state.expr}
            />
          </div>
          <div className='flex flex-wrap gap-1.5'>
            {FORMULA_RECIPES.map((recipe) => (
              <Button
                key={recipe.id}
                type='button'
                size='sm'
                variant='outline'
                className='h-7 px-2.5 text-xs'
                title={recipe.description}
                onClick={() => {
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
              >
                {recipe.label}
              </Button>
            ))}
          </div>
        </div>

        {opMismatch && (
          <Alert className='border-amber-500/40 bg-amber-500/10'>
            <AlertTriangle className='size-4 text-amber-600' />
            <AlertDescription className='flex flex-wrap items-center justify-between gap-2 text-xs'>
              <span>{opMismatch.reason}</span>
              <Button
                type='button'
                size='sm'
                variant='outline'
                className='h-7 shrink-0 px-2.5 text-xs'
                onClick={() => onOperationChange(opMismatch.expected)}
              >
                切换为 {opMismatch.label}
              </Button>
            </AlertDescription>
          </Alert>
        )}

        <div className='grid gap-1.5'>
          <Label htmlFor='pv-formula-expr'>
            定价公式表达式（单位：{currency} {symbol}，精确有理数求值）
          </Label>
          <Textarea
            id='pv-formula-expr'
            rows={4}
            className='font-mono text-xs'
            value={state.expr}
            onChange={(e) => onChange({ expr: e.target.value })}
            placeholder='例如: input_tokens / 1e6 * 2.0 + output_tokens / 1e6 * 8.0'
          />
          <p className='text-[11px] text-muted-foreground'>
            支持多行局部变量赋值（如{' '}
            <code className='font-mono'>base = 0.01; base + ...</code>
            ），最后一行返回本次调用应收金额（{currency}
            ）。禁止浮点误差，服务端采用 BigInt
            精确有理数求值并自动推导预扣上限。
          </p>
        </div>

        <Collapsible open={varsOpen} onOpenChange={setVarsOpen}>
          <CollapsibleTrigger asChild>
            <Button
              type='button'
              size='sm'
              variant='ghost'
              className='h-7 px-2 text-xs text-muted-foreground'
            >
              <span>语法规范、可用变量与内置函数速查（点击插入）</span>
              <ChevronDown
                className={`ml-1 size-3.5 transition-transform ${varsOpen ? 'rotate-180' : ''}`}
              />
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className='mt-2 space-y-2.5 rounded bg-muted/30 p-2.5'>
            <div className='space-y-1 rounded border bg-background/80 p-2'>
              <p className='text-[11px] font-semibold text-foreground'>
                语法规范速查
              </p>
              <ul className='list-disc space-y-0.5 pl-4 text-[11px] text-muted-foreground'>
                {FORMULA_SYNTAX_RULES.map((rule, idx) => (
                  <li key={idx}>{rule}</li>
                ))}
              </ul>
            </div>
            {FORMULA_VARIABLE_GROUPS.map((group) => (
              <div key={group.title} className='space-y-1'>
                <p className='text-[11px] font-medium text-muted-foreground'>
                  {group.title}
                </p>
                <div className='flex flex-wrap gap-1'>
                  {group.items.map((item) => (
                    <Button
                      key={item.token}
                      type='button'
                      size='sm'
                      variant='outline'
                      className='h-6 px-2 font-mono text-[11px]'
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
      </div>

      <Collapsible open={extrasOpen} onOpenChange={setExtrasOpen}>
        <CollapsibleTrigger asChild>
          <Button
            type='button'
            variant='outline'
            size='sm'
            className='w-full justify-between'
          >
            <span>
              高级选项（自定义提取器
              custom.*、显式预扣、异步按实校准、/v1/models 展示价）
            </span>
            <ChevronDown
              className={`size-4 transition-transform ${extrasOpen ? 'rotate-180' : ''}`}
            />
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className='mt-3 space-y-4 rounded-md border p-3'>
          <div className='space-y-2'>
            <div className='flex items-center justify-between'>
              <div>
                <p className='text-xs font-semibold'>
                  自定义计量提取器（custom.*）
                </p>
                <p className='text-[11px] text-muted-foreground'>
                  从请求体或响应体 JSON 路径提取任意数值并在公式中以{' '}
                  <code className='font-mono'>custom.变量名</code> 引用。
                </p>
              </div>
              <Button
                type='button'
                size='sm'
                variant='outline'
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
                className='grid items-end gap-2 rounded border bg-muted/20 p-2 sm:grid-cols-12'
              >
                <div className='grid gap-1 sm:col-span-2'>
                  <Label className='text-[11px]'>变量名</Label>
                  <Input
                    aria-label='提取器变量名'
                    value={row.name}
                    onChange={(e) =>
                      updateExtractor(row.id, { name: e.target.value })
                    }
                    placeholder='compute_sec'
                    className='font-mono text-xs'
                  />
                </div>
                <div className='grid gap-1 sm:col-span-2'>
                  <Label className='text-[11px]'>来源</Label>
                  <Select
                    value={row.source}
                    onValueChange={(v) =>
                      updateExtractor(row.id, {
                        source: v as 'request' | 'response',
                      })
                    }
                  >
                    <SelectTrigger className='text-xs' aria-label='提取器来源'>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value='request'>请求体 (request)</SelectItem>
                      <SelectItem value='response'>
                        响应体 (response)
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className='grid gap-1 sm:col-span-3'>
                  <Label className='text-[11px]'>JSON 路径</Label>
                  <Input
                    aria-label='提取器 JSON 路径'
                    value={row.path}
                    onChange={(e) =>
                      updateExtractor(row.id, { path: e.target.value })
                    }
                    placeholder='usage.compute_seconds'
                    className='font-mono text-xs'
                  />
                </div>
                <div className='grid gap-1 sm:col-span-2'>
                  <Label className='text-[11px]'>默认值</Label>
                  <Input
                    aria-label='提取器默认值'
                    value={row.defaultValue}
                    onChange={(e) =>
                      updateExtractor(row.id, { defaultValue: e.target.value })
                    }
                    placeholder='0'
                    className='font-mono text-xs'
                  />
                </div>
                <div className='grid gap-1 sm:col-span-2'>
                  <Label className='text-[11px]'>
                    预扣上限{row.source === 'response' ? '*' : ''}
                  </Label>
                  <Input
                    aria-label='提取器预扣上限'
                    value={row.ceiling}
                    onChange={(e) =>
                      updateExtractor(row.id, { ceiling: e.target.value })
                    }
                    placeholder={row.source === 'response' ? '必填' : '可选'}
                    className='font-mono text-xs'
                  />
                </div>
                <div className='flex justify-end sm:col-span-1'>
                  <Button
                    type='button'
                    size='icon'
                    variant='ghost'
                    aria-label='删除提取器'
                    onClick={() =>
                      onChange({
                        customExtractors: state.customExtractors.filter(
                          (item) => item.id !== row.id
                        ),
                      })
                    }
                  >
                    <Trash2 className='size-4 text-destructive' />
                  </Button>
                </div>
              </div>
            ))}
          </div>

          <div className='grid gap-2 border-t pt-3'>
            <Label htmlFor='pv-formula-reserve' className='text-xs'>
              显式预扣表达式（reserve_expr，可选，留空由引擎自动计算区间上界）
            </Label>
            <Input
              id='pv-formula-reserve'
              className='font-mono text-xs'
              value={state.reserveExpr}
              onChange={(e) => onChange({ reserveExpr: e.target.value })}
              placeholder='留空即可自动推导安全预扣上限'
            />
          </div>

          <div className='flex items-center justify-between border-t pt-3'>
            <div>
              <Label htmlFor='pv-formula-async-cal' className='text-xs'>
                异步任务完成按实校准（async_calibrate）
              </Label>
              <p className='text-[11px] text-muted-foreground'>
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

          <div className='grid gap-3 border-t pt-3 sm:grid-cols-3'>
            <div className='grid gap-1'>
              <Label htmlFor='pv-disp-prompt' className='text-xs'>
                /v1/models 输入展示价（{symbol}/1M）
              </Label>
              <Input
                id='pv-disp-prompt'
                value={state.displayPrompt}
                onChange={(e) => onChange({ displayPrompt: e.target.value })}
                placeholder='留空自动探测'
              />
            </div>
            <div className='grid gap-1'>
              <Label htmlFor='pv-disp-completion' className='text-xs'>
                /v1/models 输出展示价（{symbol}/1M）
              </Label>
              <Input
                id='pv-disp-completion'
                value={state.displayCompletion}
                onChange={(e) =>
                  onChange({ displayCompletion: e.target.value })
                }
                placeholder='留空自动探测'
              />
            </div>
            <div className='grid gap-1'>
              <Label htmlFor='pv-disp-unit' className='text-xs'>
                展示单位说明（可选）
              </Label>
              <Input
                id='pv-disp-unit'
                value={state.displayUnitLabel}
                onChange={(e) => onChange({ displayUnitLabel: e.target.value })}
                placeholder='例如 每百万像素'
              />
            </div>
          </div>
        </CollapsibleContent>
      </Collapsible>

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
