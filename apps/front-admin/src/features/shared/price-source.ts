import { z } from 'zod'
import { type PricingTemplate } from '@/api/catalog'
import { uuidSchema } from '@/lib/validation'

const templatePrefix = 'template:'

export const priceSourceSchema = z
  .string()
  .refine(
    (value) =>
      uuidSchema.safeParse(
        value.startsWith(templatePrefix)
          ? value.slice(templatePrefix.length)
          : value
      ).success,
    '请选择价格模板，或填写正确的价格版本 ID'
  )

export function templateLabel({ name, currency }: PricingTemplate) {
  return `${name}（${currency}）`
}

export function priceSourceOptions(
  templates: readonly PricingTemplate[],
  currentPriceId?: string | null
) {
  const options = templates.map((template) => ({
    value: `${templatePrefix}${template.id}`,
    label: templateLabel(template),
  }))
  if (!currentPriceId) return options
  const origin = templates.find(
    (template) => template.currentPriceVersionId === currentPriceId
  )
  return [
    {
      value: currentPriceId,
      label: `保持当前价格：${origin ? templateLabel(origin) : currentPriceId}`,
    },
    ...options,
  ]
}

export function priceVersionOptions(templates: readonly PricingTemplate[]) {
  return templates.flatMap((template) => {
    const { currentPriceVersionId: value, syncStatus } = template
    if (!value) return []
    const latest =
      syncStatus === 'SYNCED' &&
      template.syncedRevision >= template.desiredRevision
    const label = templateLabel(template)
    return [{ value, label: latest ? label : `${label}：旧价格，更新尚未同步` }]
  })
}

export function customerPriceInput(source: string) {
  return source.startsWith(templatePrefix)
    ? { billing_template_id: source.slice(templatePrefix.length) }
    : { billing_price_id: source }
}

export function supplierPriceInput(source: string) {
  return source.startsWith(templatePrefix)
    ? { cost_template_id: source.slice(templatePrefix.length) }
    : { cost_version_id: source }
}
