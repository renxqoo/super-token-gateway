import { z } from 'zod'
import { localInputToIso } from './datetime'
import { hasUnsafeInteger, parseJsonObject } from './json'
import { isValidAmount } from './money'

type AmountRule = { allowZero?: boolean; allowNegative?: boolean }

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

export const weightSchema = z
  .number({ error: '请填写权重' })
  .gt(0, '权重必须大于 0')
  .max(1000, '权重不能大于 1000')

export function amount(label: string, rule: AmountRule = {}) {
  const sign = rule.allowNegative ? '可以为负数' : '不能为负数'
  const zero = rule.allowZero ? '' : '，且不能为 0'
  return z
    .string()
    .trim()
    .min(1, `请填写${label}`)
    .refine((value) => isValidAmount(value, rule), {
      error: `${label}格式不正确：最多 18 位小数，${sign}${zero}`,
    })
}

export const currencySchema = z
  .string()
  .trim()
  .regex(/^[A-Z]{3,8}$/, '币种应为 3–8 位大写字母')

export const uuidSchema = z.uuid('请选择或填写正确的 ID')

export const optionalUuid = z
  .union([z.literal(''), z.uuid('ID 格式不正确')])
  .transform((value) => value || undefined)

export const modelNameSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,149}$/, '模型名称格式不正确')

export function identifier(label: string) {
  return z
    .string()
    .trim()
    .regex(
      /^[a-z0-9][a-z0-9_-]{1,63}$/,
      `${label}须为 2–64 个字符，以小写字母或数字开头，只能包含小写字母、数字、- 或 _`
    )
}

export const httpUrlSchema = z
  .url({ protocol: /^https?$/, error: '请填写正确的 HTTP(S) 地址' })
  .max(1000, '地址不能超过 1000 个字符')

export const emailSchema = z.email('请填写正确的邮箱')

export const newPasswordSchema = z
  .string()
  .min(8, '密码至少 8 个字符')
  .max(128, '密码不能超过 128 个字符')

export const operationsSchema = z
  .array(z.string())
  .min(1, '请至少选择一种操作类型')

export const reasonSchema = requiredText('原因', 500)

export const referenceSchema = requiredText('外部参考号', 200)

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
