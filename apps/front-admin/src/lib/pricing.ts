import { z } from 'zod'
import { dimensions } from '@gateway/ai/values'
import { atomsToDecimal, decimalToAtoms, isValidAmount } from './money'

export type RateRow = { dimension: string; price: string; per: string }
export type QuantityRow = { dimension: string; quantity: string }

type Rates = Record<string, { numerator: string; denominator: string }>

const exclusiveGroups: [string[], string[]][] = [
  [['cache_write_tokens'], ['cache_write_5m_tokens', 'cache_write_1h_tokens']],
  [['audio_ms'], ['audio_seconds']],
  [['video_ms'], ['video_seconds']],
]

export const pricingDimensions = [...dimensions]
export const usageDimensions = [...dimensions, 'reasoning_tokens']

export function ratesToRows(rates: Rates | null | undefined): RateRow[] {
  return Object.entries(rates ?? {}).map(
    ([dimension, { numerator, denominator }]) => ({
      dimension,
      price: atomsToDecimal(numerator),
      per: denominator,
    })
  )
}

export function rowsToRates(rows: RateRow[]): Rates {
  return Object.fromEntries(
    rows.map(({ dimension, price, per }) => [
      dimension,
      {
        numerator: decimalToAtoms(price, { allowZero: true }),
        denominator: per,
      },
    ])
  )
}

export function quantitiesToRows(
  quantities: Record<string, string> | null | undefined
): QuantityRow[] {
  return Object.entries(quantities ?? {}).map(([dimension, quantity]) => ({
    dimension,
    quantity,
  }))
}

export function rowsToQuantities(rows: QuantityRow[]) {
  return Object.fromEntries(
    rows.map(({ dimension, quantity }) => [dimension, quantity])
  )
}

export function missingCeilings(
  basis: string,
  rates: readonly RateRow[],
  ceilings: readonly QuantityRow[]
) {
  const required = ['requests', 'output_tokens']
  if (basis === 'INPUT_CHARACTERS') required.push('characters')
  return required.filter(
    (name) =>
      rates.some(({ dimension }) => dimension === name) &&
      !ceilings.some(
        ({ dimension, quantity }) =>
          dimension === name && /[1-9]/.test(quantity)
      )
  )
}

function hasDuplicates(values: string[]) {
  return new Set(values).size !== values.length
}

function findRateConflict(names: string[]) {
  return exclusiveGroups.find(
    ([left, right]) =>
      left.some((name) => names.includes(name)) &&
      right.some((name) => names.includes(name))
  )
}

export const rateRowsSchema = z
  .array(
    z.object({
      dimension: z.string().min(1, '请选择计费项'),
      price: z
        .string()
        .trim()
        .refine((value) => isValidAmount(value, { allowZero: true }), {
          error: '单价格式不正确',
        }),
      per: z
        .string()
        .trim()
        .regex(/^[1-9][0-9]{0,37}$/, '数量必须是正整数'),
    })
  )
  .min(1, '请至少添加一个计费项')
  .superRefine((rows, ctx) => {
    const names = rows.map(({ dimension }) => dimension)
    if (hasDuplicates(names))
      ctx.addIssue({ code: 'custom', message: '计费项不能重复' })
    if (
      names.includes('cache_write_12h_tokens') &&
      !names.includes('cache_write_tokens')
    )
      ctx.addIssue({
        code: 'custom',
        message: '12 小时缓存写入需要同时配置缓存写入总量单价',
      })
    const conflict = findRateConflict(names)
    if (conflict)
      ctx.addIssue({
        code: 'custom',
        message: `${conflict[0].join('、')} 不能与 ${conflict[1].join('、')} 同时使用`,
      })
  })

function quantityRows(pattern: RegExp, message: string) {
  return z
    .array(
      z.object({
        dimension: z.string().min(1, '请选择计量项'),
        quantity: z.string().trim().regex(pattern, message),
      })
    )
    .superRefine((rows, ctx) => {
      const names = rows.map(({ dimension }) => dimension)
      if (hasDuplicates(names))
        ctx.addIssue({ code: 'custom', message: '计量项不能重复' })
      const conflict = findRateConflict(names)
      if (conflict)
        ctx.addIssue({
          code: 'custom',
          message: `${conflict[0].join('、')} 不能与 ${conflict[1].join('、')} 同时使用`,
        })
    })
}

export const ceilingRowsSchema = quantityRows(
  /^(0|[1-9][0-9]{0,37})$/,
  '上限必须是非负整数'
)

export const usageRowsSchema = quantityRows(
  /^(0|[1-9][0-9]{0,19})(\.[0-9]{1,18})?$/,
  '用量必须是非负数，最多 18 位小数'
)
