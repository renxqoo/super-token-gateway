import { z } from 'zod'
import { type SettlementCurrency } from '@gateway/kernel'
import { localInputToIso } from './datetime'
import { hasUnsafeInteger, parseJsonObject } from './json'
import {
  currencyDecimalsFor,
  isValidCurrencyAmount,
  type AmountRule,
  type CurrencyCatalog,
} from './money'

export function requiredText(label: string, max: number) {
  return z
    .string()
    .trim()
    .min(1, `请填写${label}`)
    .max(max, `${label}不能超过 ${max} 个字符`)
}

export function optionalText(label: string, max: number) {
  return z
    .string()
    .trim()
    .max(max, `${label}不能超过 ${max} 个字符`)
    .transform((value) => value || undefined)
}

export function integer(label: string, min: number, max: number) {
  return z
    .number({ error: `请填写${label}` })
    .int(`${label}必须是整数`)
    .min(min, `${label}不能小于 ${min}`)
    .max(max, `${label}不能大于 ${max}`)
}

export const currencyCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3,8}$/, '请选择有效的结算币种')

export function currencyAmount(
  label: string,
  currency: SettlementCurrency,
  rule: AmountRule = {},
  catalog?: CurrencyCatalog
) {
  const effectiveCatalog = rule.registry ?? rule.catalog ?? catalog
  const maxDec =
    rule.decimals ?? currencyDecimalsFor(currency, effectiveCatalog)
  const sign = rule.allowNegative ? '支持正负值' : '不能为负数'
  const zero = rule.allowZero ? '' : '且不能为 0'
  return z
    .string()
    .trim()
    .min(1, `请填写${label}`)
    .refine((value) => isValidCurrencyAmount(value, currency, rule, catalog), {
      error: `${label}格式不正确：最多 ${maxDec} 位小数，${sign}${zero}`,
    })
}

export const ratePerMillionSchema = z
  .string()
  .trim()
  .regex(
    /^(?:(?:0|[1-9][0-9]{0,37})(?:\.[0-9]{1,18})?|(?:0|[1-9][0-9]{0,37})\/[1-9][0-9]{0,37})$/,
    '请填写非负数字或分数格式的每百万 Token 单价'
  )

export const optionalRatePerMillionSchema = z
  .string()
  .trim()
  .refine(
    (value) => value === '' || ratePerMillionSchema.safeParse(value).success,
    '请填写非负数字或分数格式的每百万 Token 单价'
  )

export const planCodeSchema = z
  .string()
  .trim()
  .regex(
    /^[a-z0-9][a-z0-9_-]{1,63}$/,
    '编码须为 2–64 位，以小写字母或数字开头，仅含小写字母、数字、- 或 _'
  )

export const organizationSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .refine(
    (value) =>
      value === '' || /^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])?$/.test(value),
    {
      error:
        'Slug 须为 3–63 位小写字母、数字或连字符，且不能以连字符开头或结尾',
    }
  )

export const uuidSchema = z.uuid('请填写有效的 UUID')

export const optionalUuid = z
  .union([z.literal(''), z.uuid('UUID 格式不正确')])
  .transform((value) => value || undefined)

export const httpUrlSchema = z
  .url({ protocol: /^https?$/, error: '请填写正确的 HTTP(S) 地址' })
  .max(1000, '地址不能超过 1000 个字符')

export const emailSchema = z.email('请填写正确的邮箱')

export const newPasswordSchema = z
  .string()
  .min(8, '密码至少 8 个字符')
  .max(128, '密码不能超过 128 个字符')

export const jsonObjectText = z.string().transform((value, ctx) => {
  const parsed = parseJsonObject(value)
  if (parsed && !hasUnsafeInteger(parsed)) return parsed
  ctx.addIssue({
    code: 'custom',
    message: parsed
      ? 'JSON 中有整数超出安全范围，提交后会失真'
      : '请填写有效的 JSON 对象',
  })
  return z.NEVER
})

export function optionalDateTimeInput(original?: string | null) {
  return z.string().transform((value, ctx) => {
    if (!value) return undefined
    const iso = localInputToIso(value, original)
    if (iso) return iso
    ctx.addIssue({ code: 'custom', message: '时间格式不正确' })
    return z.NEVER
  })
}

export const optionalDateTime = optionalDateTimeInput()

export function createIdempotencyKey(prefix: string): string {
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  return `${prefix}_${random}`
}
