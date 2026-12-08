import { z } from 'zod'
import { localInputToIso } from '@/lib/datetime'
import { requiredText } from '@/lib/validation'

export const minorAmount = z
  .string()
  .trim()
  .regex(/^[1-9][0-9]{0,12}$/, '请填写以最小货币单位计的正整数')
  .refine((value) => Number(value) <= 1e12, '金额超过上限')

export const currencyCode = (label: string) =>
  z.string().regex(/^[A-Z]{3,8}$/, `请选择${label}`)

export const channelReference = (label: string) =>
  requiredText(label, 200).regex(
    /^[a-z][a-z0-9_-]{0,31}:\S+$/,
    '格式为“渠道标识:渠道单号”，如 wechat:4200001234，渠道标识用小写字母开头'
  )

export const requiredTime = z.string().transform((value, ctx) => {
  const iso = localInputToIso(value)
  if (iso) return iso
  ctx.addIssue({ code: 'custom', message: '请填写有效时间' })
  return z.NEVER
})
