import { useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { parityApi } from '@/api'
import { Download, Loader2, Upload } from 'lucide-react'
import { toast } from 'sonner'
import {
  batchReceiptCsvTemplate,
  downloadCsv,
  parseBatchReceiptCsv,
} from '@/lib/csv'
import { receiptRejectionMessage } from '@/lib/status'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'

type SubmitOutcome = {
  line: number
  attempt_id: string
  evidence_ref: string
  status: string
  ok: boolean
  message: string
}

const batchChunkSize = 100

export function BatchReceiptImportDialog({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient()
  const [rawCsv, setRawCsv] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [outcomes, setOutcomes] = useState<SubmitOutcome[] | null>(null)

  const parsed = useMemo(
    () => (rawCsv.trim() ? parseBatchReceiptCsv(rawCsv) : null),
    [rawCsv]
  )
  const validRows = useMemo(
    () => (parsed?.rows ?? []).filter((row) => row.receipt !== null),
    [parsed]
  )
  const invalidRows = useMemo(
    () => (parsed?.rows ?? []).filter((row) => row.receipt === null),
    [parsed]
  )

  async function handleFileChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    if (!file) return
    const text = await file.text()
    setRawCsv(text)
    setOutcomes(null)
    setSubmitError(null)
  }

  async function handleSubmit() {
    if (validRows.length === 0) return
    setSubmitting(true)
    setSubmitError(null)
    const results: SubmitOutcome[] = []
    try {
      for (let i = 0; i < validRows.length; i += batchChunkSize) {
        const slice = validRows.slice(i, i + batchChunkSize)
        const receipts = slice.map((row) => row.receipt!)
        const response = await parityApi.submitReconciliationReceipt({
          receipts,
        })
        const returned = response.data.results ?? []
        const byAttempt = new Map(
          returned.map((entry) => [entry.attempt_id, entry.status])
        )
        for (const [idx, row] of slice.entries()) {
          const indexed = returned[idx]
          const status =
            indexed && indexed.attempt_id === row.attempt_id
              ? indexed.status
              : (byAttempt.get(row.attempt_id) ?? 'unknown')
          const ok = status === 'accepted' || status === 'replayed'
          results.push({
            line: row.line,
            attempt_id: row.attempt_id,
            evidence_ref: row.evidence_ref,
            status,
            ok,
            message:
              status === 'accepted'
                ? '已受理'
                : status === 'replayed'
                  ? '幂等重放（已登记）'
                  : receiptRejectionMessage(status),
          })
        }
      }
      setOutcomes(results)
      const okCount = results.filter((r) => r.ok).length
      const failCount = results.length - okCount
      toast.success(
        failCount === 0
          ? `批量导入完成：成功 ${okCount} 条`
          : `批量导入完成：成功 ${okCount} 条，拒绝 ${failCount} 条`
      )
    } catch (error) {
      if (results.length > 0) setOutcomes(results)
      setSubmitError(
        error instanceof Error
          ? error.message
          : '批量提交中断，已处理的前序批次结果保留在下方'
      )
    } finally {
      if (results.length > 0) {
        for (const key of [
          'reconciliation-cases',
          'overview-action-items',
          'holds',
          'conservation',
          'supplier-statement',
        ]) {
          void queryClient.invalidateQueries({ queryKey: [key] })
        }
      }
      setSubmitting(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !submitting && onClose()}>
      <DialogContent
        className='max-h-[90svh] overflow-y-auto sm:max-w-3xl'
        onInteractOutside={(event) => event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>批量导入供应商对账凭证（CSV）</DialogTitle>
          <DialogDescription>
            支持上传或粘贴供应商账单核对 CSV，单次自动按每批 100
            条提交至对账引擎并返回逐行结果。
          </DialogDescription>
        </DialogHeader>

        <div className='space-y-4'>
          <div className='flex flex-wrap items-center gap-2'>
            <Button
              type='button'
              size='sm'
              variant='outline'
              onClick={() =>
                downloadCsv(
                  'reconciliation-receipts-template.csv',
                  batchReceiptCsvTemplate
                )
              }
            >
              <Download /> 下载 CSV 模板
            </Button>
            <Button type='button' size='sm' variant='outline' asChild>
              <label className='cursor-pointer'>
                <Upload /> 选择 CSV 文件
                <input
                  type='file'
                  accept='.csv,text/csv'
                  className='hidden'
                  onChange={(e) => void handleFileChange(e)}
                />
              </label>
            </Button>
          </div>

          <div className='grid gap-1.5'>
            <Label htmlFor='batch-receipt-csv'>CSV 内容</Label>
            <Textarea
              id='batch-receipt-csv'
              rows={6}
              className='font-mono text-xs'
              placeholder={batchReceiptCsvTemplate}
              value={rawCsv}
              onChange={(event) => {
                setRawCsv(event.target.value)
                setOutcomes(null)
                setSubmitError(null)
              }}
            />
          </div>

          {parsed?.headerError && (
            <Alert variant='destructive'>
              <AlertTitle>表头校验失败</AlertTitle>
              <AlertDescription>{parsed.headerError}</AlertDescription>
            </Alert>
          )}

          {parsed && !parsed.headerError && (
            <div className='space-y-2'>
              <div className='flex flex-wrap items-center gap-2 text-xs'>
                <span>共解析 {parsed.rows.length} 行</span>
                <Badge variant='secondary'>可提交 {validRows.length} 行</Badge>
                {invalidRows.length > 0 && (
                  <Badge variant='destructive'>
                    格式错误 {invalidRows.length} 行（提交时跳过）
                  </Badge>
                )}
              </div>
              <div className='max-h-56 overflow-auto rounded-md border'>
                <table className='w-full text-left text-xs'>
                  <thead className='bg-muted/50 text-muted-foreground'>
                    <tr>
                      <th className='px-2.5 py-1.5'>行号</th>
                      <th className='px-2.5 py-1.5'>调用 ID</th>
                      <th className='px-2.5 py-1.5'>凭证编号</th>
                      <th className='px-2.5 py-1.5'>结论 / 金额</th>
                      <th className='px-2.5 py-1.5'>校验结果</th>
                    </tr>
                  </thead>
                  <tbody className='divide-y'>
                    {parsed.rows.slice(0, 50).map((row) => (
                      <tr key={row.line}>
                        <td className='px-2.5 py-1.5 tabular-nums'>
                          {row.line}
                        </td>
                        <td className='px-2.5 py-1.5 font-mono'>
                          {row.attempt_id ? row.attempt_id.slice(0, 8) : '—'}
                        </td>
                        <td className='px-2.5 py-1.5'>
                          {row.evidence_ref || '—'}
                        </td>
                        <td className='px-2.5 py-1.5'>
                          {row.verdict}
                          {row.supplier_cost ? ` · ${row.supplier_cost}` : ''}
                        </td>
                        <td className='px-2.5 py-1.5'>
                          {row.error ? (
                            <span className='text-destructive'>
                              {row.error}
                            </span>
                          ) : (
                            <span className='text-emerald-600'>校验通过</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {parsed.rows.length > 50 && (
                <p className='text-xs text-muted-foreground'>
                  预览仅展示前 50 行，提交时会处理全部 {validRows.length}{' '}
                  条有效记录。
                </p>
              )}
            </div>
          )}

          {submitError && (
            <Alert variant='destructive'>
              <AlertTitle>提交失败</AlertTitle>
              <AlertDescription>{submitError}</AlertDescription>
            </Alert>
          )}

          {outcomes && (
            <div className='space-y-2'>
              <h4 className='text-sm font-medium'>导入执行结果</h4>
              <div className='max-h-56 overflow-auto rounded-md border'>
                <table className='w-full text-left text-xs'>
                  <thead className='bg-muted/50 text-muted-foreground'>
                    <tr>
                      <th className='px-2.5 py-1.5'>调用 ID</th>
                      <th className='px-2.5 py-1.5'>凭证编号</th>
                      <th className='px-2.5 py-1.5'>结果</th>
                    </tr>
                  </thead>
                  <tbody className='divide-y'>
                    {outcomes.map((item) => (
                      <tr key={item.line}>
                        <td className='px-2.5 py-1.5 font-mono'>
                          #{item.line} · {item.attempt_id.slice(0, 8)}
                        </td>
                        <td className='px-2.5 py-1.5'>{item.evidence_ref}</td>
                        <td className='px-2.5 py-1.5'>
                          <span
                            className={
                              item.ok ? 'text-emerald-600' : 'text-destructive'
                            }
                          >
                            {item.message}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button
            type='button'
            variant='outline'
            disabled={submitting}
            onClick={onClose}
          >
            关闭
          </Button>
          <Button
            type='button'
            disabled={submitting || validRows.length === 0}
            onClick={() => void handleSubmit()}
          >
            {submitting && <Loader2 className='animate-spin' />}
            提交 {validRows.length} 条有效凭证
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
