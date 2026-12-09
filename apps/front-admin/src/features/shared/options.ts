import { operations } from '@gateway/ai/values'

export const operationOptions = operations.map((value) => ({
  value,
  label: value,
}))

export const walletPolicyOptions = [
  { value: 'GIFT_FIRST', label: '优先使用赠金' },
  { value: 'CASH_FIRST', label: '优先使用现金' },
  { value: 'EARLIEST_EXPIRY', label: '优先使用最早到期的额度' },
]

export const routingStrategyOptions = [
  { value: 'WEIGHTED', label: '按权重' },
  { value: 'ROUND_ROBIN', label: '轮询' },
  { value: 'LEAST_LATENCY', label: '最低延迟' },
]

const orgKindOptions = [
  { value: 'PERSONAL', label: '个人' },
  { value: 'ENTERPRISE', label: '企业' },
]

export function orgKindLabel(kind: string) {
  return optionLabel(orgKindOptions, kind)
}

export const organizationRoleOptions = [
  { value: 'OWNER', label: '所有者' },
  { value: 'ADMIN', label: '管理员' },
  { value: 'FINANCE', label: '财务' },
  { value: 'DEVELOPER', label: '开发者' },
  { value: 'VIEWER', label: '只读成员' },
]

export function optionLabel(
  options: readonly { value: string; label: string }[],
  value: string | null | undefined
) {
  return options.find((option) => option.value === value)?.label ?? value ?? '—'
}
