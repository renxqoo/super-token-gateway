import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { pricingApi } from '@/api'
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
  formatCurrencyAtoms,
  formatPerMillionRate,
  type CurrencyRegistry,
} from '@/lib/money'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import {
  guardrailCheckLabel,
  perTokenToPerMillionString,
} from './pricing-formula-helpers'
import { WILDCARD_MODEL } from './pricing-version-payload'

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
    <div className='min-w-0 space-y-3 rounded-md border bg-muted/20 p-3'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <div className='min-w-0 flex-1'>
          <p className='text-xs font-semibold'>
            公式试算与保存前护栏沙箱（Preview Sandbox）
          </p>
          <p className='text-[11px] text-muted-foreground'>
            运行多组典型探测样本，实时校验非负性、自动区间预扣上限覆盖、输出单调性与毛利状态。
          </p>
        </div>
        <Button
          type='button'
          size='sm'
          variant='secondary'
          className='shrink-0'
          disabled={mutation.isPending}
          onClick={() => mutation.mutate()}
        >
          <FlaskConical className='size-3.5' />
          {mutation.isPending ? '试算校验中…' : '试算与护栏检查'}
        </Button>
      </div>

      {activeError && (
        <Alert variant='destructive'>
          <AlertDescription className='text-xs'>{activeError}</AlertDescription>
        </Alert>
      )}

      {activeResult && (
        <div className='min-w-0 space-y-3'>
          <div className='flex flex-wrap items-center gap-1.5'>
            <Badge
              variant={
                !activeResult.valid
                  ? 'destructive'
                  : hasWarningCheck
                    ? 'secondary'
                    : 'default'
              }
              className={
                hasWarningCheck
                  ? 'gap-1 border-amber-500/40 bg-amber-500/15 text-[11px] text-amber-700 dark:text-amber-300'
                  : 'gap-1 text-[11px]'
              }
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
            {activeResult.checks.map((chk) => (
              <Badge
                key={chk.id}
                variant={chk.ok ? 'outline' : 'destructive'}
                className='gap-1 text-[11px]'
                title={chk.message}
              >
                {chk.ok ? (
                  <CheckCircle2 className='size-3 text-emerald-600' />
                ) : (
                  <AlertTriangle className='size-3' />
                )}
                {guardrailCheckLabel(chk.id)}
              </Badge>
            ))}
            {(promptPerM || completionPerM) && (
              <Badge
                variant='secondary'
                className='font-mono text-[11px]'
                title={`原始单 Token 口径：输入 ${activeResult.display_rates.prompt ?? '—'} / 输出 ${activeResult.display_rates.completion ?? '—'}`}
              >
                目录展示价：输入{' '}
                {promptPerM
                  ? formatPerMillionRate(promptPerM, currency, registry)
                  : '—'}{' '}
                · 输出{' '}
                {completionPerM
                  ? formatPerMillionRate(completionPerM, currency, registry)
                  : '—'}
              </Badge>
            )}
          </div>

          {activeResult.errors.length > 0 && (
            <Alert variant='destructive'>
              <AlertDescription className='space-y-1 text-xs'>
                {activeResult.errors.map((msg, idx) => (
                  <div key={idx}>{msg}</div>
                ))}
              </AlertDescription>
            </Alert>
          )}

          {activeResult.samples.length > 0 && (
            <div className='w-full overflow-x-auto rounded-md border bg-background'>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className='text-xs'>探测场景</TableHead>
                    <TableHead className='text-right text-xs'>
                      实际客户价
                    </TableHead>
                    <TableHead className='text-right text-xs'>
                      预扣上限
                    </TableHead>
                    <TableHead className='text-right text-xs'>
                      基准成本
                    </TableHead>
                    <TableHead className='text-right text-xs'>毛利</TableHead>
                    <TableHead className='text-xs'>中间变量（参考）</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {activeResult.samples.map((sample, idx) => {
                    const neg =
                      sample.gross_margin_atoms !== null &&
                      BigInt(sample.gross_margin_atoms) < 0n
                    return (
                      <TableRow key={`${sample.label}-${idx}`}>
                        <TableCell className='text-xs font-medium whitespace-nowrap'>
                          {sample.label}
                        </TableCell>
                        <TableCell className='text-right font-mono text-xs whitespace-nowrap tabular-nums'>
                          {formatCurrencyAtoms(sample.actual_atoms, currency, {
                            registry,
                          })}
                        </TableCell>
                        <TableCell className='text-right font-mono text-xs whitespace-nowrap tabular-nums'>
                          {formatCurrencyAtoms(sample.reserve_atoms, currency, {
                            registry,
                          })}
                        </TableCell>
                        <TableCell className='text-right font-mono text-xs whitespace-nowrap tabular-nums'>
                          {sample.supplier_atoms !== null
                            ? formatCurrencyAtoms(
                                sample.supplier_atoms,
                                currency,
                                { registry }
                              )
                            : '—'}
                        </TableCell>
                        <TableCell
                          className={`text-right font-mono text-xs whitespace-nowrap tabular-nums ${neg ? 'font-semibold text-destructive' : ''}`}
                        >
                          {sample.gross_margin_atoms !== null
                            ? formatCurrencyAtoms(
                                sample.gross_margin_atoms,
                                currency,
                                { showSign: true, registry }
                              )
                            : '—'}
                        </TableCell>
                        <TableCell className='max-w-[220px] font-mono text-[11px] break-words whitespace-normal text-muted-foreground'>
                          {sample.terms.length > 0
                            ? sample.terms
                                .map((t) => `${t.name}=${t.amount_major}`)
                                .join(' · ')
                            : '—'}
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
