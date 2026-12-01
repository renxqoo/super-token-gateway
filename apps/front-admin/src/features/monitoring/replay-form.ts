import { z } from 'zod'
import { isoToLocalInput, localInputToIso } from '@/lib/datetime'

const hourMs = 3_600_000

const requiredDateTime = (label: string) =>
  z.string().transform((value, ctx) => {
    const iso = value ? localInputToIso(value) : undefined
    if (iso) return iso
    ctx.addIssue({ code: 'custom', message: `请填写正确的${label}` })
    return z.NEVER
  })

export const replaySchema = z
  .object({
    policy_version: z
      .string()
      .trim()
      .regex(/^[0-9a-f]{64}$/, '策略版本须为 64 位小写十六进制字符'),
    from: requiredDateTime('开始时间'),
    to: requiredDateTime('结束时间'),
  })
  .superRefine(({ from, to }, ctx) => {
    const duration = Date.parse(to) - Date.parse(from)
    if (duration <= 0 || duration > 24 * hourMs)
      ctx.addIssue({
        code: 'custom',
        path: ['to'],
        message: '结束时间必须晚于开始时间，且间隔不超过 24 小时',
      })
  })

export function replayDefaults(finding?: {
  policy_version: string
  window_start: string
}) {
  if (!finding) return { policy_version: '', from: '', to: '' }
  const end = new Date(Date.parse(finding.window_start) + hourMs)
  return {
    policy_version: finding.policy_version,
    from: isoToLocalInput(finding.window_start),
    to: isoToLocalInput(end.toISOString()),
  }
}
