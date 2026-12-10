import { SERVICE_POINTS } from '@gateway/kernel'
import { decimalToAtoms } from './money'

export function downloadCsv(filename: string, csvText: string) {
  const content = csvText.startsWith('\uFEFF') ? csvText : `\uFEFF${csvText}`
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}

export function parseCsv(raw: string): string[][] {
  const text = raw.replace(/^\uFEFF/, '')
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        field += ch
      }
      continue
    }
    if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      row.push(field.trim())
      field = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(field.trim())
      if (row.some((cell) => cell.length > 0)) rows.push(row)
      row = []
      field = ''
    } else {
      field += ch
    }
  }
  row.push(field.trim())
  if (row.some((cell) => cell.length > 0)) rows.push(row)
  return rows
}

const uuidRegex =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const currencyRegex = /^[A-Z]{3,8}$/
const providerReqRegex = /^[A-Za-z0-9._:/-]{1,256}$/

export type ParsedBatchReceipt =
  | {
      request_id: string
      attempt_id: string
      account_id: string
      channel_id: string
      currency: string
      provider_request_id: string
      evidence_ref: string
      verdict: 'NOT_EXECUTED'
      match_reason?: string
    }
  | {
      request_id: string
      attempt_id: string
      account_id: string
      channel_id: string
      currency: string
      provider_request_id: string
      evidence_ref: string
      verdict: 'FINAL'
      supplier_cost_atoms: string
      match_reason?: string
    }

export type ParsedBatchReceiptRow = {
  line: number
  attempt_id: string
  evidence_ref: string
  verdict: string
  supplier_cost: string
  receipt: ParsedBatchReceipt | null
  error: string | null
}

export const batchReceiptCsvTemplate = [
  'request_id,attempt_id,account_id,channel_id,currency,provider_request_id,evidence_ref,verdict,supplier_cost,match_reason',
  '00000000-0000-4000-8000-000000000001,00000000-0000-4000-8000-000000000002,00000000-0000-4000-8000-000000000003,00000000-0000-4000-8000-000000000004,USD,req_vendor_001,inv-2026-12-001,FINAL,0.0125,供应商月账单核对',
].join('\n')

export function parseBatchReceiptCsv(text: string): {
  headerError: string | null
  rows: ParsedBatchReceiptRow[]
} {
  const table = parseCsv(text)
  if (table.length === 0) {
    return { headerError: 'CSV 内容为空', rows: [] }
  }
  const headers = table[0]!.map((h) => h.toLowerCase())
  const required = [
    'request_id',
    'attempt_id',
    'account_id',
    'channel_id',
    'currency',
    'evidence_ref',
    'verdict',
  ]
  const missing = required.filter((col) => !headers.includes(col))
  if (missing.length > 0) {
    return {
      headerError: `缺少必填表头列：${missing.join('、')}`,
      rows: [],
    }
  }
  const col = (name: string) => headers.indexOf(name)
  const get = (cells: string[], name: string) => {
    const idx = col(name)
    return idx >= 0 ? (cells[idx] ?? '').trim() : ''
  }

  const rows: ParsedBatchReceiptRow[] = []
  for (let i = 1; i < table.length; i++) {
    const cells = table[i]!
    const line = i + 1
    const request_id = get(cells, 'request_id')
    const attempt_id = get(cells, 'attempt_id')
    const account_id = get(cells, 'account_id')
    const channel_id = get(cells, 'channel_id')
    const currency = get(cells, 'currency').toUpperCase()
    const rawProviderReqId = get(cells, 'provider_request_id')
    const evidence_ref = get(cells, 'evidence_ref')
    const verdict = get(cells, 'verdict').toUpperCase()
    const supplier_cost = get(cells, 'supplier_cost')
    const match_reason = get(cells, 'match_reason')

    const errors: string[] = []
    if (!uuidRegex.test(request_id)) errors.push('request_id 非合法 UUID')
    if (!uuidRegex.test(attempt_id)) errors.push('attempt_id 非合法 UUID')
    if (!uuidRegex.test(account_id)) errors.push('account_id 非合法 UUID')
    if (!uuidRegex.test(channel_id)) errors.push('channel_id 非合法 UUID')
    if (!currencyRegex.test(currency) || currency === SERVICE_POINTS) {
      errors.push('currency 须为合法的法币币种代码')
    }
    if (!evidence_ref || evidence_ref.length > 512) errors.push('缺少凭证编号')
    if (match_reason.length > 500) errors.push('match_reason 最多 500 个字符')
    if (verdict !== 'FINAL' && verdict !== 'NOT_EXECUTED') {
      errors.push('verdict 须为 FINAL 或 NOT_EXECUTED')
    }
    const provider_request_id =
      rawProviderReqId ||
      (verdict === 'NOT_EXECUTED' && uuidRegex.test(attempt_id)
        ? `not-executed:${attempt_id.toLowerCase()}`
        : '')
    if (!providerReqRegex.test(provider_request_id)) {
      errors.push('缺少合法的 provider_request_id')
    }
    let supplier_cost_atoms = ''
    if (verdict === 'FINAL') {
      try {
        supplier_cost_atoms = decimalToAtoms(supplier_cost, { allowZero: true })
      } catch {
        errors.push('FINAL 结论需填写合法的 supplier_cost')
      }
    }

    if (errors.length > 0) {
      rows.push({
        line,
        attempt_id,
        evidence_ref,
        verdict,
        supplier_cost,
        receipt: null,
        error: errors.join('；'),
      })
      continue
    }

    const base = {
      request_id,
      attempt_id,
      account_id,
      channel_id,
      currency,
      provider_request_id,
      evidence_ref,
      ...(match_reason ? { match_reason } : {}),
    }
    rows.push({
      line,
      attempt_id,
      evidence_ref,
      verdict,
      supplier_cost,
      receipt:
        verdict === 'NOT_EXECUTED'
          ? { ...base, verdict: 'NOT_EXECUTED' }
          : { ...base, verdict: 'FINAL', supplier_cost_atoms },
      error: null,
    })
  }
  return { headerError: null, rows }
}
