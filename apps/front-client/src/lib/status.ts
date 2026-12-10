export type Tone = 'success' | 'warning' | 'danger' | 'info' | 'neutral'

type StatusMeta = { label: string; tone: Tone }

const statuses = {
  enabled: {
    true: { label: '启用', tone: 'success' },
    false: { label: '停用', tone: 'neutral' },
  },
  invitation: {
    ACTIVE: { label: '已激活', tone: 'success' },
    ACCEPTED: { label: '已接受', tone: 'success' },
    PENDING: { label: '待接受', tone: 'warning' },
    REVOKED: { label: '已撤销', tone: 'neutral' },
    EXPIRED: { label: '已过期', tone: 'danger' },
  },
  delivery: {
    SENT: { label: '已发送', tone: 'success' },
    PENDING: { label: '待发送', tone: 'warning' },
    CANCELLED: { label: '已取消', tone: 'neutral' },
    FAILED: { label: '发送失败', tone: 'danger' },
  },
  allocation: {
    ACTIVE: { label: '已生效', tone: 'success' },
    DEPLETED: { label: '已用完', tone: 'neutral' },
    REVOKED: { label: '已收回', tone: 'neutral' },
    EXPIRED: { label: '已过期', tone: 'danger' },
  },
  orgKind: {
    PERSONAL: { label: '个人工作空间', tone: 'neutral' },
    ENTERPRISE: { label: '企业组织', tone: 'info' },
  },
  orgStatus: {
    ACTIVE: { label: '正常', tone: 'success' },
    SUSPENDED: { label: '已停用', tone: 'danger' },
  },
  orgRole: {
    OWNER: { label: '所有者', tone: 'info' },
    ADMIN: { label: '管理员', tone: 'info' },
    FINANCE: { label: '财务', tone: 'warning' },
    DEVELOPER: { label: '开发者', tone: 'neutral' },
    VIEWER: { label: '只读成员', tone: 'neutral' },
  },
  lotKind: {
    CASH: { label: '现金充值', tone: 'success' },
    GRANT: { label: '赠金', tone: 'info' },
    MEMBER_ALLOCATION: { label: '成员额度', tone: 'info' },
  },
  pointsLotKind: {
    CASH: { label: '付费积分', tone: 'success' },
    GRANT: { label: '赠送积分', tone: 'info' },
    MEMBER_ALLOCATION: { label: '成员额度', tone: 'info' },
  },
  keyRole: {
    INVOKER: { label: '推理调用', tone: 'info' },
    VIEWER: { label: '只读元数据', tone: 'neutral' },
    BILLING: { label: '账务查询', tone: 'warning' },
    ADMIN: { label: '管理权限', tone: 'danger' },
  },
  spendWindow: {
    MONTHLY: { label: '按月', tone: 'neutral' },
    DAILY: { label: '按天', tone: 'neutral' },
    LIFETIME: { label: '总计', tone: 'neutral' },
  },
  application: {
    PENDING: { label: '待审批', tone: 'warning' },
    OPENING: { label: '开通中', tone: 'info' },
    OPEN: { label: '已开通', tone: 'success' },
    REJECTED: { label: '已拒绝', tone: 'danger' },
    WITHDRAWN: { label: '已撤回', tone: 'neutral' },
    WAITING_FOR_OWNER: { label: '等待所有者激活', tone: 'warning' },
    INVITATION_EXPIRED: { label: '邀请已过期', tone: 'danger' },
    REVOKED: { label: '已撤销', tone: 'neutral' },
  },
  charge: {
    SETTLED: { label: '已结算', tone: 'success' },
    RELEASED: { label: '已释放', tone: 'neutral' },
    DEBT: { label: '产生欠款', tone: 'danger' },
    MODERATION_BLOCKED: { label: '内容拦截', tone: 'warning' },
    UNKNOWN_RESOLVED: { label: '未知已处理', tone: 'info' },
  },
  transaction: {
    CREDIT: { label: '入账', tone: 'success' },
    REFUND: { label: '退款', tone: 'warning' },
    ADJUST: { label: '客户调账', tone: 'info' },
    SUPPLIER_RECHARGE: { label: '上游充值', tone: 'success' },
    SUPPLIER_ADJUST: { label: '上游调账', tone: 'info' },
  },
} satisfies Record<string, Record<string, StatusMeta>>

export const orgRoleValues = [
  'OWNER',
  'ADMIN',
  'FINANCE',
  'DEVELOPER',
  'VIEWER',
] as const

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

export function allocationDisplayStatus(
  status: string,
  availableAtoms: string,
  spentAtoms: string
) {
  if (
    status === 'ACTIVE' &&
    BigInt(availableAtoms) === 0n &&
    BigInt(spentAtoms) > 0n
  ) {
    return 'DEPLETED'
  }
  return status
}
