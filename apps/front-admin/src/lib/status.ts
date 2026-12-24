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
    PERSONAL: { label: '个人客户', tone: 'neutral' },
    TEAM: { label: '组织客户', tone: 'info' },
  },
  enterpriseApplicationStatus: {
    PENDING: { label: '待审核', tone: 'warning' },
    APPROVED: { label: '已通过', tone: 'success' },
    REJECTED: { label: '已驳回', tone: 'danger' },
    CANCELLED: { label: '已撤回', tone: 'neutral' },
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
  priceVersionLifecycle: {
    ACTIVE: { label: '生效中', tone: 'success' },
    SCHEDULED: { label: '待生效预约', tone: 'info' },
    SUPERSEDED: { label: '已替代', tone: 'neutral' },
    RETIRED: { label: '已停用', tone: 'warning' },
    CANCELLED: { label: '已撤销', tone: 'danger' },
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
  channelHealthStatus: {
    healthy: { label: '有样本健康', tone: 'success' },
    standby: { label: '无样本待命', tone: 'neutral' },
    degraded: { label: '部分冷却', tone: 'warning' },
    open: { label: '熔断中', tone: 'danger' },
    draining: { label: '摘流中', tone: 'warning' },
    disabled: { label: '已停用', tone: 'neutral' },
    auto_disabled: { label: '自动停用', tone: 'danger' },
  },
  channelForcedStatus: {
    NORMAL: { label: '强制正常', tone: 'info' },
    DRAINING: { label: '临时摘流', tone: 'warning' },
    DISABLED: { label: '临时停用', tone: 'danger' },
  },
  channelHealthEvent: {
    PROBE_OK: { label: '探活成功', tone: 'success' },
    PROBE_FAIL: { label: '探活失败', tone: 'danger' },
    CIRCUIT_OPEN: { label: '触发熔断', tone: 'danger' },
    CIRCUIT_RESET: { label: '解除熔断', tone: 'info' },
    SOFT_BUDGET_DISABLED: { label: '软预算停用', tone: 'warning' },
    RUNTIME_OVERRIDE: { label: '运行时覆盖', tone: 'info' },
  },
  usageChargeStatus: {
    SETTLED: { label: '已结算', tone: 'success' },
    ERROR: { label: '异常', tone: 'danger' },
  },
  asyncTaskStatus: {
    QUEUED: { label: '排队中', tone: 'neutral' },
    PROCESSING: { label: '处理中', tone: 'info' },
    SUCCEEDED: { label: '已完成', tone: 'success' },
    FAILED: { label: '已失败', tone: 'danger' },
    CANCELLED: { label: '已取消', tone: 'warning' },
  },
  refundEligibility: {
    PENDING: { label: '待判定', tone: 'neutral' },
    AUTO_REFUNDED: { label: '已自动退款', tone: 'success' },
    DENIED_USER_CANCELLED: { label: '拒退（用户取消）', tone: 'neutral' },
    DENIED_POLICY_OR_CLIENT: { label: '拒退（策略/驳回）', tone: 'neutral' },
    DENIED_UPSTREAM_BILLED: { label: '拒退（上游已计费）', tone: 'warning' },
    DENIED_ABUSE_LIMIT: { label: '拒退（超限）', tone: 'danger' },
    MANUAL_REVIEW: { label: '待人工复核', tone: 'warning' },
    NOT_APPLICABLE: { label: '不适用', tone: 'neutral' },
  },
  usageMonitorSeverity: {
    INFO: { label: '提示', tone: 'info' },
    WARN: { label: '警告', tone: 'warning' },
    CRITICAL: { label: '严重', tone: 'danger' },
  },
  usageMonitorStatus: {
    OPEN: { label: '待处理', tone: 'danger' },
    ACKNOWLEDGED: { label: '已确认', tone: 'warning' },
    RESOLVED: { label: '已解决', tone: 'success' },
  },
  usageMonitorRule: {
    SPEND_SPIKE: { label: '费用突增', tone: 'warning' },
    ERROR_BURST: { label: '高频报错', tone: 'danger' },
    HIGH_REJECT_RATE: { label: '高拒绝率', tone: 'warning' },
    KEY_ABUSE: { label: '密钥滥用', tone: 'danger' },
    IP_BLOCK_BURST: { label: 'IP 白名单拦截突增', tone: 'danger' },
  },
} satisfies Record<string, Record<string, StatusMeta>>

export type StatusDomain = keyof typeof statuses

export function statusMeta(domain: StatusDomain, value: string): StatusMeta {
  const entries: Record<string, StatusMeta> = statuses[domain]
  return Object.hasOwn(entries, value)
    ? entries[value]
    : { label: value, tone: 'neutral' }
}
