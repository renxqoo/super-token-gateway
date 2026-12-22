export type Tone = 'success' | 'warning' | 'danger' | 'info' | 'neutral'

type StatusMeta = { label: string; tone: Tone }

const statuses = {
  enabled: {
    true: { label: '启用', tone: 'success' },
    false: { label: '停用', tone: 'neutral' },
  },
  disabled: {
    false: { label: '正常', tone: 'success' },
    true: { label: '已停用', tone: 'danger' },
  },
  userRole: {
    SUPER_ADMIN: { label: '超级管理员', tone: 'info' },
    USER: { label: '普通用户', tone: 'neutral' },
  },
  orgKind: {
    PERSONAL: { label: '个人空间', tone: 'neutral' },
    TEAM: { label: '团队组织', tone: 'info' },
  },
  currency: {
    USD: { label: 'USD', tone: 'info' },
    CNY: { label: 'CNY', tone: 'success' },
    POINTS: { label: 'POINTS', tone: 'warning' },
  },
  currencyKind: {
    FIAT: { label: '法币', tone: 'info' },
    VIRTUAL: { label: '虚拟积分', tone: 'warning' },
  },
  fxStatus: {
    ACTIVE: { label: '生效中', tone: 'success' },
    SCHEDULED: { label: '待生效', tone: 'info' },
    EXPIRED: { label: '已过期', tone: 'neutral' },
    CANCELLED: { label: '已作废', tone: 'danger' },
  },
  pricingSide: {
    CUSTOMER: { label: '客户售价', tone: 'info' },
    SUPPLIER: { label: '供应商成本', tone: 'warning' },
  },
  modifierLayer: {
    PRODUCT: { label: '产品层', tone: 'info' },
    COMMERCIAL: { label: '商业层', tone: 'success' },
  },
  modifierKind: {
    MULTIPLIER: { label: '倍率调价', tone: 'info' },
    EXACT_RATE_CARD: { label: '切换价卡', tone: 'warning' },
  },
  overrideKind: {
    MULTIPLIER: { label: '折扣倍率', tone: 'info' },
    EXACT_PRICE: { label: '专属价卡', tone: 'warning' },
  },
  keyHealth: {
    HEALTHY: { label: '健康', tone: 'success' },
    COOLDOWN: { label: '冷却中', tone: 'warning' },
    DISABLED: { label: '已停用', tone: 'neutral' },
  },
  pricingSource: {
    MANUAL: { label: '手动配置', tone: 'neutral' },
    SYNC: { label: '社区同步', tone: 'info' },
  },
  pricingSyncStatus: {
    added: { label: '新增', tone: 'success' },
    updated: { label: '变更', tone: 'warning' },
    unchanged: { label: '未变化', tone: 'neutral' },
    skipped: { label: '已跳过', tone: 'danger' },
  },
  paymentOrder: {
    PENDING: { label: '待支付', tone: 'warning' },
    PAID: { label: '已支付', tone: 'success' },
    PARTIALLY_REFUNDED: { label: '部分退款', tone: 'info' },
    REFUNDED: { label: '已全额退款', tone: 'neutral' },
    CHARGEBACK: { label: '拒付争议', tone: 'danger' },
    FAILED: { label: '支付失败', tone: 'danger' },
    EXPIRED: { label: '已过期', tone: 'neutral' },
  },
  paymentOrderKind: {
    TOPUP: { label: '余额充值', tone: 'info' },
    SUBSCRIPTION: { label: '套餐订阅', tone: 'success' },
  },
  paymentRefund: {
    PENDING: { label: '退款处理中', tone: 'warning' },
    SUCCEEDED: { label: '退款成功', tone: 'success' },
    FAILED: { label: '退款失败', tone: 'danger' },
  },
  planCycle: {
    MONTHLY: { label: '按月', tone: 'info' },
    YEARLY: { label: '按年', tone: 'success' },
  },
  resetInterval: {
    DAILY: { label: '每日重置', tone: 'warning' },
    MONTHLY: { label: '每月重置', tone: 'info' },
  },
  referralTrigger: {
    FIRST_TOPUP: { label: '首次充值', tone: 'success' },
    TOPUP: { label: '充值返佣', tone: 'info' },
    USAGE: { label: '消费返佣', tone: 'neutral' },
  },
} satisfies Record<string, Record<string, StatusMeta>>

export type StatusDomain = keyof typeof statuses

export function statusMeta(domain: StatusDomain, value: string): StatusMeta {
  const entries: Record<string, StatusMeta> = statuses[domain]
  return Object.hasOwn(entries, value)
    ? entries[value]
    : { label: value, tone: 'neutral' }
}
