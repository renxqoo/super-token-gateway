import { describe, expect, it } from 'vitest'
import { parseBatchReceiptCsv, parseCsv } from '../csv'

const reqId = '11111111-1111-4111-8111-111111111111'
const attId1 = '22222222-2222-4222-8222-222222222222'
const attId2 = '33333333-3333-4333-8333-333333333333'
const accId = '44444444-4444-4444-8444-444444444444'
const chId = '55555555-5555-4555-8555-555555555555'

describe('parseCsv and parseBatchReceiptCsv', () => {
  it('handles quoted commas, escaped quotes, and CRLF endings', () => {
    const parsed = parseCsv('a,b,c\r\n"hello, world","say ""hi""",123\r\n')
    expect(parsed).toEqual([
      ['a', 'b', 'c'],
      ['hello, world', 'say "hi"', '123'],
    ])
  })

  it('parses FINAL and NOT_EXECUTED receipts, auto-filling provider_request_id for NOT_EXECUTED', () => {
    const csv = [
      'request_id,attempt_id,account_id,channel_id,currency,provider_request_id,evidence_ref,verdict,supplier_cost,match_reason',
      `${reqId},${attId1},${accId},${chId},usd,prov-1,inv-001,FINAL,1.25,账单行 1`,
      `${reqId},${attId2},${accId},${chId},USD,,inv-002,NOT_EXECUTED,,上游确认未执行`,
      `bad-uuid,${attId2},${accId},${chId},USD,prov-3,inv-003,FINAL,-5,`,
    ].join('\n')

    const res = parseBatchReceiptCsv(csv)
    expect(res.headerError).toBeNull()
    expect(res.rows).toHaveLength(3)
    expect(res.rows[0]?.error).toBeNull()
    expect(res.rows[0]?.receipt).toEqual({
      request_id: reqId,
      attempt_id: attId1,
      account_id: accId,
      channel_id: chId,
      currency: 'USD',
      provider_request_id: 'prov-1',
      evidence_ref: 'inv-001',
      verdict: 'FINAL',
      supplier_cost_atoms: '1250000000000000000',
      match_reason: '账单行 1',
    })
    expect(res.rows[1]?.error).toBeNull()
    expect(res.rows[1]?.receipt).toEqual({
      request_id: reqId,
      attempt_id: attId2,
      account_id: accId,
      channel_id: chId,
      currency: 'USD',
      provider_request_id: `not-executed:${attId2}`,
      evidence_ref: 'inv-002',
      verdict: 'NOT_EXECUTED',
      match_reason: '上游确认未执行',
    })
    expect(res.rows[2]?.receipt).toBeNull()
    expect(res.rows[2]?.error).toContain('request_id')
  })

  it('rejects missing required header columns', () => {
    const res = parseBatchReceiptCsv('request_id,attempt_id\n1,2')
    expect(res.headerError).toContain('缺少必填表头列')
    expect(res.rows).toEqual([])
  })

  it('rejects POINTS currency and overly long match_reason in CSV rows', () => {
    const longReason = 'a'.repeat(501)
    const csv = [
      'request_id,attempt_id,account_id,channel_id,currency,provider_request_id,evidence_ref,verdict,supplier_cost,match_reason',
      `${reqId},${attId1},${accId},${chId},POINTS,prov-1,inv-001,FINAL,1,${longReason}`,
    ].join('\n')
    const res = parseBatchReceiptCsv(csv)
    expect(res.rows[0]?.receipt).toBeNull()
    expect(res.rows[0]?.error).toContain('法币')
    expect(res.rows[0]?.error).toContain('match_reason')
  })
})
