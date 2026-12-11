import { useMemo, useState } from 'react'
import { upstreamApi, type AccountingConnection } from '@/api/upstream'
import { parseCsv, downloadCsv } from '@/lib/csv'
import { decimalToAtoms } from '@/lib/money'
import { useApiMutation } from '@/hooks/use-api-mutation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { ErrorAlert } from '@/components/display/error-alert'

const columns = ['provider_request_id', 'evidence_ref', 'amount']
const reference = /^[A-Za-z0-9._:/-]{1,256}$/

function mapCsv(text: string) {
  if (!text.trim()) return { items: [], error: null }
  if (new TextEncoder().encode(text).length > 64 * 1024)
    return { items: [], error: 'CSV 文件最多 64 KiB。' }
  const [header = [], ...rows] = parseCsv(text)
  const indexes = columns.map((column) => header.indexOf(column))
  if (indexes.some((index) => index < 0))
    return { items: [], error: 'CSV 需要上游请求 ID、凭证号和法币金额三列。' }
  if (rows.length > 100)
    return { items: [], error: '每次最多导入 100 条回执。' }
  const items = []
  for (const [line, row] of rows.entries()) {
    const [id, evidence, amount] = indexes.map(
      (index) => row[index]?.trim() ?? ''
    )
    try {
      if (!reference.test(id ?? '') || !reference.test(evidence ?? ''))
        throw Error()
      items.push({
        provider_request_id: id!,
        evidence_ref: evidence!,
        supplier_cost_atoms: decimalToAtoms(amount ?? '', { allowZero: true }),
      })
    } catch {
      return {
        items: [],
        error: `第 ${line + 2} 行的请求 ID、凭证号或金额无效。`,
      }
    }
  }
  return { items, error: null }
}

const resultLabels: Record<string, string> = {
  accepted: '已接收',
  replayed: '已接收过',
  receipt_conflict: '需要复核',
  inbox_full: '待匹配队列已满',
}

export function SupplierReceiptImport({
  connection,
}: {
  connection: AccountingConnection
}) {
  const allowedCurrencies = [
    ...new Set(
      [
        connection.import_currency,
        connection.poll?.currency,
        connection.webhook?.currency,
      ].filter((value): value is string => typeof value === 'string' && !!value)
    ),
  ]
  const [currency, setCurrency] = useState(allowedCurrencies[0] ?? '')
  const [text, setText] = useState('')
  const [fileError, setFileError] = useState<string | null>(null)
  const prepared = useMemo(() => mapCsv(text), [text])
  const submit = useApiMutation({
    mutationFn: () =>
      upstreamApi.importSupplierReceipts(connection.account_id, connection.id, {
        revision: connection.revision,
        currency,
        items: prepared.items,
      }),
    successText: '账单提交完成',
    inlineError: true,
    refresh: [
      'upstream-account-accounting',
      'supplier-receipt-review',
      'upstream-accounts',
    ],
  })
  if (!connection.active || !allowedCurrencies.length) return null
  return (
    <details className='space-y-2'>
      <summary className='cursor-pointer font-medium'>导入上游账单</summary>
      <form
        className='space-y-2'
        onSubmit={(event) => {
          event.preventDefault()
          if (currency && prepared.items.length) submit.mutate()
        }}
      >
        <Button
          type='button'
          size='sm'
          variant='ghost'
          onClick={() =>
            downloadCsv('supplier-receipts.csv', columns.join(',') + '\n')
          }
        >
          下载 CSV 模板
        </Button>
        <Label className='grid gap-2'>
          账单币种
          <select
            className='rounded-md border p-1'
            value={currency}
            onChange={(e) => {
              setCurrency(e.target.value)
              submit.reset()
            }}
          >
            {allowedCurrencies.map((item) => (
              <option key={item}>{item}</option>
            ))}
          </select>
        </Label>
        <Label className='grid gap-2'>
          CSV 文件
          <Input
            type='file'
            accept='.csv,text/csv'
            onChange={async (event) => {
              const file = event.target.files?.[0]
              if (!file) return
              setFileError(null)
              submit.reset()
              if (file.size > 64 * 1024) {
                setFileError('请选择小于 64 KiB 的 CSV 文件。')
                return
              }
              setText(await file.text())
            }}
          />
        </Label>
        <Label className='grid gap-2'>
          CSV 内容
          <Textarea
            value={text}
            rows={4}
            onChange={(e) => {
              setText(e.target.value)
              submit.reset()
              setFileError(null)
            }}
          />
        </Label>
        {(fileError || prepared.error) && (
          <p role='alert' className='text-destructive'>
            {fileError ?? prepared.error}
          </p>
        )}
        {!!prepared.items.length && <p>{prepared.items.length} 条可提交回执</p>}
        {submit.isError && <ErrorAlert error={submit.error} write />}
        {submit.data && (
          <ul aria-label='账单导入结果' className='max-h-32 overflow-auto'>
            {submit.data.data.results.map((row, i) => (
              <li key={i}>
                {row.evidence_ref} · {resultLabels[row.status] ?? row.status}
              </li>
            ))}
          </ul>
        )}
        <Button
          type='submit'
          size='sm'
          disabled={
            !currency ||
            !prepared.items.length ||
            !!fileError ||
            submit.isPending
          }
        >
          提交回执
        </Button>
      </form>
    </details>
  )
}
