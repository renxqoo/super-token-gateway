export type Tone = 'success' | 'warning' | 'danger' | 'info' | 'neutral'

type StatusMeta = { label: string; tone: Tone }

const statuses = {
  enabled: {
    true: { label: '启用', tone: 'success' },
    false: { label: '已吊销', tone: 'danger' },
  },
  orgKind: {
    PERSONAL: { label: '个人工作空间', tone: 'neutral' },
    TEAM: { label: '团队组织', tone: 'info' },
  },
  orgRole: {
    OWNER: { label: '所有者', tone: 'info' },
    ADMIN: { label: '管理员', tone: 'warning' },
    MEMBER: { label: '成员', tone: 'neutral' },
  },
  spendWindow: {
    DAILY: { label: '按天', tone: 'neutral' },
    MONTHLY: { label: '按月', tone: 'neutral' },
    LIFETIME: { label: '总计', tone: 'neutral' },
  },
  chargeStatus: {
    SETTLED: { label: '已结算', tone: 'success' },
    ERROR: { label: '调用失败', tone: 'danger' },
  },
  grantSource: {
    SIGNUP_BONUS: { label: '注册赠金', tone: 'info' },
    TOPUP_BONUS: { label: '充值满赠', tone: 'success' },
    REDEEM_CODE: { label: '兑换码', tone: 'success' },
    REFERRAL_REWARD: { label: '邀请返利', tone: 'info' },
    ADMIN_GRANT: { label: '平台赠送', tone: 'info' },
  },
  transactionKind: {
    TOPUP: { label: '充值入账', tone: 'success' },
    USAGE_BATCH: { label: '推理扣费', tone: 'neutral' },
    CHARGE_REFUND: { label: '计费退款', tone: 'info' },
    REFUND: { label: '支付退款', tone: 'warning' },
    CHARGEBACK: { label: '争议拒付', tone: 'danger' },
    GRANT_CREDIT: { label: '赠金入账', tone: 'success' },
    GRANT_EXPIRE: { label: '赠金过期', tone: 'neutral' },
    SUBSCRIPTION_GRANT: { label: '订阅额度发放', tone: 'info' },
    SUBSCRIPTION_RESET: { label: '订阅额度重置', tone: 'info' },
    SUBSCRIPTION_EXPIRE: { label: '订阅到期', tone: 'neutral' },
    REDEEM: { label: '兑换码领取', tone: 'success' },
    REFERRAL_REWARD: { label: '邀请返利', tone: 'success' },
    REFERRAL_CLAWBACK: { label: '返利追回', tone: 'danger' },
    ADMIN_ADJUST: { label: '平台调账', tone: 'warning' },
  },
  orderKind: {
    TOPUP: { label: '余额充值', tone: 'info' },
    SUBSCRIPTION: { label: '套餐订阅', tone: 'info' },
  },
  orderStatus: {
    PENDING: { label: '待支付', tone: 'warning' },
    PAID: { label: '已支付', tone: 'success' },
    PARTIALLY_REFUNDED: { label: '部分退款', tone: 'warning' },
    REFUNDED: { label: '已退款', tone: 'neutral' },
    CHARGEBACK: { label: '已拒付', tone: 'danger' },
    FAILED: { label: '支付失败', tone: 'danger' },
    EXPIRED: { label: '已过期', tone: 'neutral' },
  },
  paymentProvider: {
    stripe: { label: 'Stripe', tone: 'info' },
    alipay: { label: '支付宝', tone: 'info' },
    wechat: { label: '微信支付', tone: 'success' },
    epay: { label: '易支付 (EPay)', tone: 'neutral' },
  },
  subscriptionStatus: {
    ACTIVE: { label: '生效中', tone: 'success' },
    PAST_DUE: { label: '待续费', tone: 'warning' },
    CANCELLED: { label: '已取消', tone: 'neutral' },
    EXPIRED: { label: '已过期', tone: 'danger' },
  },
  billingCycle: {
    MONTHLY: { label: '按月付费', tone: 'neutral' },
    YEARLY: { label: '按年付费', tone: 'info' },
  },
  resetInterval: {
    DAILY: { label: '每日重置', tone: 'info' },
    MONTHLY: { label: '每月重置', tone: 'neutral' },
  },
  invoiceStatus: {
    ISSUED: { label: '已开具', tone: 'success' },
    VOID: { label: '已作废', tone: 'neutral' },
  },
  referralTrigger: {
    FIRST_TOPUP: { label: '首充奖励', tone: 'success' },
    TOPUP: { label: '充值返利', tone: 'info' },
    USAGE: { label: '消费返利', tone: 'info' },
  },
  invitationStatus: {
    PENDING: { label: '待接受', tone: 'warning' },
    ACCEPTED: { label: '已接受', tone: 'success' },
    EXPIRED: { label: '已过期', tone: 'danger' },
  },
  oauthProvider: {
    github: { label: 'GitHub', tone: 'neutral' },
    google: { label: 'Google', tone: 'info' },
  },
} satisfies Record<string, Record<string, StatusMeta>>

export const orgRoleValues = ['OWNER', 'ADMIN', 'MEMBER'] as const

export type StatusDomain = keyof typeof statuses

export function statusMeta(domain: StatusDomain, value: string): StatusMeta {
  const entries: Record<string, StatusMeta> = statuses[domain]
  return Object.hasOwn(entries, value)
    ? entries[value]
    : { label: value, tone: 'neutral' }
}

export function statusLabel(domain: StatusDomain, value: string): string {
  return statusMeta(domain, value).label
}
