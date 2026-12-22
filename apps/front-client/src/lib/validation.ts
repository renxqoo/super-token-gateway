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
  const decimals = currencyDecimalsFor(currency, catalog)
  const sign = rule.allowNegative ? '可以为负数' : '不能为负数'
  const zero = rule.allowZero ? '' : '，且不能为 0'
  return z
    .string()
    .trim()
    .min(1, `请填写${label}`)
    .refine((value) => isValidCurrencyAmount(value, currency, rule, catalog), {
      error: `${label}格式不正确：最多 ${decimals} 位小数，${sign}${zero}`,
    })
}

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

export const uuidSchema = z.uuid('请选择或填写正确的 ID')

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

export const optionalDateTime = z.string().transform((value, ctx) => {
  if (!value) return undefined
  const iso = localInputToIso(value)
  if (iso) return iso
  ctx.addIssue({ code: 'custom', message: '时间格式不正确' })
  return z.NEVER
})
