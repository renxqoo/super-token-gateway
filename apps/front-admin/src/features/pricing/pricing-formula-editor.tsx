import { useState } from 'react'
import { type CurrencyRegistry } from '@gateway/console-ui/lib/money'
import { cn } from '@gateway/console-ui/lib/utils'
import { Alert, AlertDescription } from '@gateway/console-ui/ui/alert'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@gateway/console-ui/ui/collapsible'
import { Label } from '@gateway/console-ui/ui/label'
import { Textarea } from '@gateway/console-ui/ui/textarea'
import { type PricingSide } from '@gateway/kernel'
import { AlertTriangle, ChevronDown } from 'lucide-react'
import { toast } from 'sonner'
import { type PricingOperation } from '@/api/pricing'
import { operationLabel, operationModality } from '@/lib/pricing'
import { PricingFormulaAdvancedSection } from './pricing-formula-advanced-section'
import { PricingFormulaAiHelper } from './pricing-formula-ai-helper'
import {
  buildFormulaSpecFromForm,
  detectFormulaOperationMismatch,
  FORMULA_RECIPES,
  FORMULA_VARIABLE_GROUPS,
  nextFormulaRowId,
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
            定价公式 IDE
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
              <span className='font-mono-tabular'>BigInt Rational DSL</span>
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

        <PricingFormulaAdvancedSection
          symbol={symbol}
          state={state}
          extrasOpen={extrasOpen}
          onExtrasOpenChange={setExtrasOpen}
          onChange={onChange}
        />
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
