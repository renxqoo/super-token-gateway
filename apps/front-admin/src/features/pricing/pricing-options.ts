export const pricingSideOptions = [
  { value: 'CUSTOMER', label: '客户售价' },
  { value: 'SUPPLIER', label: '上游成本' },
]

export const pricingBasisOptions = [
  { value: 'PROVIDER_USAGE', label: '上游返回用量' },
  { value: 'REQUEST_COMPLETION', label: '按请求完成' },
  { value: 'INPUT_CHARACTERS', label: '按输入字符' },
]

export const overrideKindOptions = [
  { value: 'EXACT_PRICE', label: '指定价格' },
  { value: 'MULTIPLIER', label: '价格倍率' },
]
