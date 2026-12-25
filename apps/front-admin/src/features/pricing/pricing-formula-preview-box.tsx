import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { pricingApi } from '@/api'
import {
  formatCurrencyAtoms,
  formatPerMillionRate,
  type CurrencyRegistry,
} from '@gateway/console-ui/lib/money'
import { cn } from '@gateway/console-ui/lib/utils'
import { Alert, AlertDescription } from '@gateway/console-ui/ui/alert'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import { type FormulaSpec, type PricingSide } from '@gateway/kernel'
import {
  AlertTriangle,
  CheckCircle2,
  FlaskConical,
  XCircle,
} from 'lucide-react'
import { type FormulaPreviewResult, type PricingOperation } from '@/api/pricing'
import { describeError } from '@/lib/api-error'
import {
  guardrailCheckLabel,
  perTokenToPerMillionString,
} from './pricing-formula-helpers'
import { WILDCARD_MODEL } from './pricing-version-payload'

const PLACEHOLDER_GUARDRAIL_CHECKS = [
  '语法编译',
  '非负校验',
  '预扣覆盖',
  '输出单调性',
  '基准成本匹配',
  '正毛利校验',
] as const

type Props = {
  modelId: string
  operation: PricingOperation
  side: PricingSide
  currency: string
  registry: CurrencyRegistry
  buildFormulaSpec: () => FormulaSpec
  previewKey: string
}

export function PricingFormulaPreviewBox({
  modelId,
  operation,
  side,
  currency,
  registry,
  buildFormulaSpec,
  previewKey,
}: Props) {
  const [previewState, setPreviewState] = useState<{
    key: string
    result: FormulaPreviewResult | null
    error: string | null
  }>({ key: '', result: null, error: null })

  const activeResult =
    previewState.key === previewKey ? previewState.result : null
  const activeError =
    previewState.key === previewKey ? previewState.error : null

  const mutation = useMutation({
    mutationFn: async () => {
      const spec = buildFormulaSpec()
      return pricingApi.previewFormula({
        model_id: modelId === WILDCARD_MODEL ? null : modelId,
        operation,
        side,
        currency,
        formula: spec,
      })
    },
    onSuccess: ({ data }) => {
      setPreviewState({ key: previewKey, result: data, error: null })
    },
    onError: (err) => {
      setPreviewState({
        key: previewKey,
        result: null,
        error: describeError(err).message,
      })
    },
  })

  const hasWarningCheck = Boolean(
    activeResult?.valid && activeResult.checks.some((chk) => !chk.ok)
  )
  const promptPerM = activeResult
    ? perTokenToPerMillionString(activeResult.display_rates.prompt)
    : null
  const completionPerM = activeResult
    ? perTokenToPerMillionString(activeResult.display_rates.completion)
    : null

  return (
    <div className='min-w-0 space-y-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-4'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <Button
          type='button'
          size='sm'
          className='h-8 shrink-0 px-3.5 text-[12.5px]'
          disabled={mutation.isPending}
          onClick={() => mutation.mutate()}
        >
          <FlaskConical className='size-3.5' />
          {mutation.isPending ? '试算校验中…' : '试算与护栏检查'}
        </Button>

        {activeResult ? (
          <Badge
            variant={
              !activeResult.valid
                ? 'destructive'
                : hasWarningCheck
                  ? 'warning'
                  : 'success'
            }
            className='gap-1 text-[11.5px] font-semibold'
          >
            {!activeResult.valid ? (
              <XCircle className='size-3' />
            ) : hasWarningCheck ? (
              <AlertTriangle className='size-3' />
            ) : (
              <CheckCircle2 className='size-3' />
            )}
            {!activeResult.valid
              ? '护栏校验未通过'
              : hasWarningCheck
                ? '护栏通过（存在负毛利告警）'
                : '护栏校验通过'}
          </Badge>
        ) : (
          <span className='text-[11.5px] text-[var(--text-muted)]'>
            实时护栏与探测沙盒
          </span>
        )}
      </div>

      {activeError && (
        <Alert variant='destructive'>
          <AlertDescription className='text-[12px]'>
            {activeError}
          </AlertDescription>
        </Alert>
      )}

      {!activeResult && !activeError && (
        <div className='space-y-3'>
          <div className='grid grid-cols-2 gap-2'>
            {PLACEHOLDER_GUARDRAIL_CHECKS.map((label) => (
              <div
                key={label}
                className='flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-[12px] font-medium text-[var(--text-muted)]'
              >
                <span className='size-1.5 rounded-full bg-[var(--border-strong)]' />
                <span>{label}</span>
              </div>
            ))}
          </div>
          <p className='text-[12px] leading-relaxed text-[var(--text-muted)]'>
            点击上方「试算与护栏检查」运行多组典型探测样本，实时校验非负性、自动区间预扣上限覆盖、输出单调性与毛利安全。
          </p>
        </div>
      )}

      {activeResult && (
        <div className='min-w-0 space-y-3.5'>
          {activeResult.checks.length > 0 && (
            <div className='grid grid-cols-2 gap-2'>
              {activeResult.checks.map((chk) => (
                <div
                  key={chk.id}
                  title={chk.message}
                  className={cn(
                    'flex items-center gap-2 rounded-lg border px-3 py-2 text-[12px]',
                    chk.ok
                      ? 'border-[var(--status-success-border)] bg-[var(--status-success-bg)] font-medium text-[var(--status-success)]'
                      : 'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] font-semibold text-[var(--status-danger)]'
                  )}
                >
                  {chk.ok ? (
                    <CheckCircle2
                      aria-hidden='true'
                      className='size-3.5 shrink-0'
                    />
                  ) : (
                    <AlertTriangle
                      aria-hidden='true'
                      className='size-3.5 shrink-0'
                    />
                  )}
                  <span className='truncate'>
                    {guardrailCheckLabel(chk.id)}
                  </span>
                </div>
              ))}
            </div>
          )}

          {(promptPerM || completionPerM) && (
            <div
              className='font-mono-tabular flex flex-wrap items-center gap-2 rounded-lg border border-[var(--brand-border)] bg-[var(--brand-soft)] px-3 py-2 text-[11.5px] font-medium text-[var(--brand-on-soft)]'
              title={`原始单 Token 口径：输入 ${activeResult.display_rates.prompt ?? '—'} / 输出 ${activeResult.display_rates.completion ?? '—'}`}
            >
              <span>
                目录展示价：输入{' '}
                {promptPerM
                  ? formatPerMillionRate(promptPerM, currency, registry)
                  : '—'}{' '}
                · 输出{' '}
                {completionPerM
                  ? formatPerMillionRate(completionPerM, currency, registry)
                  : '—'}
              </span>
            </div>
          )}

          {activeResult.errors.length > 0 && (
            <Alert variant='destructive'>
              <AlertDescription className='space-y-1 text-[12px]'>
                {activeResult.errors.map((msg, idx) => (
                  <div key={idx}>{msg}</div>
                ))}
              </AlertDescription>
            </Alert>
          )}

          {activeResult.samples.length > 0 && (
            <div className='w-full overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]'>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className='px-3 text-[11.5px]'>
                      探测场景
                    </TableHead>
                    <TableHead className='px-2 text-right text-[11.5px]'>
                      实际客户价
                    </TableHead>
                    <TableHead className='px-2 text-right text-[11.5px]'>
                      预扣上限
                    </TableHead>
                    <TableHead className='px-2 text-right text-[11.5px]'>
                      基准成本
                    </TableHead>
                    <TableHead className='px-3 text-right text-[11.5px]'>
                      毛利
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {activeResult.samples.map((sample, idx) => {
                    const neg =
                      sample.gross_margin_atoms !== null &&
                      BigInt(sample.gross_margin_atoms) < 0n
                    const pos =
                      sample.gross_margin_atoms !== null &&
                      BigInt(sample.gross_margin_atoms) > 0n
                    return (
                      <TableRow
                        key={`${sample.label}-${idx}`}
                        className={cn(
                          'h-auto',
                          neg &&
                            'bg-[var(--status-danger-bg)] hover:bg-[var(--status-danger-bg)]'
                        )}
                      >
                        <TableCell className='px-3 py-2.5'>
                          <div
                            className={cn(
                              'text-[12px] whitespace-nowrap',
                              neg
                                ? 'font-semibold text-[var(--status-danger)]'
                                : 'font-medium text-[var(--text-primary)]'
                            )}
                          >
                            {sample.label}
                          </div>
                          {sample.terms.length > 0 && (
                            <div className='font-mono-tabular mt-0.5 text-[11px] break-words whitespace-normal text-[var(--text-muted)]'>
                              {sample.terms
                                .map((t) => `${t.name}=${t.amount_major}`)
                                .join(' · ')}
                            </div>
                          )}
                        </TableCell>
                        <TableCell
                          className={cn(
                            'font-mono-tabular px-2 py-2.5 text-right text-[12px] whitespace-nowrap',
                            neg && 'font-semibold text-[var(--status-danger)]'
                          )}
                        >
                          {formatCurrencyAtoms(sample.actual_atoms, currency, {
                            registry,
                          })}
                        </TableCell>
                        <TableCell className='font-mono-tabular px-2 py-2.5 text-right text-[12px] whitespace-nowrap text-[var(--text-secondary)]'>
                          {formatCurrencyAtoms(sample.reserve_atoms, currency, {
                            registry,
                          })}
                        </TableCell>
                        <TableCell className='font-mono-tabular px-2 py-2.5 text-right text-[12px] whitespace-nowrap text-[var(--text-muted)]'>
                          {sample.supplier_atoms !== null
                            ? formatCurrencyAtoms(
                                sample.supplier_atoms,
                                currency,
                                { registry }
                              )
                            : '—'}
                        </TableCell>
                        <TableCell className='font-mono-tabular px-3 py-2.5 text-right text-[12px] whitespace-nowrap'>
                          <div
                            className={cn(
                              neg
                                ? 'font-bold text-[var(--status-danger)]'
                                : pos
                                  ? 'font-semibold text-[var(--status-success)]'
                                  : 'text-[var(--text-muted)]'
                            )}
                          >
                            {sample.gross_margin_atoms !== null
                              ? formatCurrencyAtoms(
                                  sample.gross_margin_atoms,
                                  currency,
                                  { showSign: true, registry }
                                )
                              : '—'}
                          </div>
                          {sample.margin_bps && (
                            <div
                              className={cn(
                                'text-[10.5px]',
                                neg
                                  ? 'font-semibold text-[var(--status-danger)]'
                                  : 'text-[var(--status-success)]'
                              )}
                            >
                              {Number(sample.margin_bps) > 0 ? '+' : ''}
                              {(Number(sample.margin_bps) / 100).toFixed(1)}%
                            </div>
                          )}
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
