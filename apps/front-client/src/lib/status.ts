export type Tone = 'success' | 'warning' | 'danger' | 'info' | 'neutral'

type StatusMeta = { label: string; tone: Tone }

const statuses = {
  sync: {
    PENDING: { label: '待同步', tone: 'warning' },
    SYNCED: { label: '已同步', tone: 'success' },
    FAILED: { label: '同步失败', tone: 'danger' },
  },
  enabled: {
    true: { label: '启用', tone: 'success' },
    false: { label: '停用', tone: 'neutral' },
  },
  user: {
    ACTIVE: { label: '正常', tone: 'success' },
    SUSPENDED: { label: '已停用', tone: 'danger' },
    PENDING_ACTIVATION: { label: '待激活', tone: 'warning' },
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
    EXHAUSTED: { label: '已用尽', tone: 'neutral' },
    REVOKED: { label: '已收回', tone: 'neutral' },
    EXPIRED: { label: '已过期', tone: 'danger' },
  },
  orgKind: {
    PERSONAL: { label: '个人工作空间', tone: 'neutral' },
    TEAM: { label: '团队组织', tone: 'info' },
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
  migration: {
    SYNCING: { label: '同步中', tone: 'info' },
    READY: { label: '已就绪', tone: 'success' },
  },
  upstream: {
    ACTIVE: { label: '可用', tone: 'success' },
    DISABLED: { label: '已停用', tone: 'neutral' },
    RECONCILE_REQUIRED: { label: '需要对账', tone: 'danger' },
  },
  channelHealth: {
    CLOSED: { label: '正常', tone: 'success' },
    HALF_OPEN: { label: '恢复探测', tone: 'warning' },
    OPEN: { label: '已熔断', tone: 'danger' },
  },
  charge: {
    SETTLED: { label: '已结算', tone: 'success' },
    RELEASED: { label: '已释放', tone: 'neutral' },
    DEBT: { label: '产生欠款', tone: 'danger' },
    MODERATION_BLOCKED: { label: '内容拦截', tone: 'warning' },
    UNKNOWN_RESOLVED: { label: '未知已处理', tone: 'info' },
  },
  hold: {
    HELD: { label: '预扣中', tone: 'info' },
    SETTLED: { label: '已结算', tone: 'success' },
    RELEASED: { label: '已释放', tone: 'neutral' },
    UNKNOWN: { label: '结果未知', tone: 'danger' },
    CONFLICT: { label: '冲突', tone: 'danger' },
  },
  task: {
    QUEUED: { label: '排队中', tone: 'neutral' },
    PROCESSING: { label: '处理中', tone: 'info' },
    SUCCEEDED: { label: '成功', tone: 'success' },
    FAILED: { label: '失败', tone: 'danger' },
    CANCELLED: { label: '已取消', tone: 'neutral' },
  },
  refund: {
    PENDING: { label: '待判定', tone: 'warning' },
    AUTO_REFUNDED: { label: '已自动退款', tone: 'success' },
    DENIED_USER_CANCELLED: { label: '用户取消，不退款', tone: 'neutral' },
    DENIED_POLICY_OR_CLIENT: {
      label: '策略或客户端原因，不退款',
      tone: 'neutral',
    },
    DENIED_UPSTREAM_BILLED: { label: '上游已计费，不退款', tone: 'neutral' },
    DENIED_ABUSE_LIMIT: { label: '达到滥用限制，不退款', tone: 'danger' },
    MANUAL_REVIEW: { label: '需人工审核', tone: 'warning' },
    NOT_APPLICABLE: { label: '不适用', tone: 'neutral' },
  },
  transaction: {
    CREDIT: { label: '入账', tone: 'success' },
    REFUND: { label: '退款', tone: 'warning' },
    ADJUST: { label: '客户调账', tone: 'info' },
    SUPPLIER_RECHARGE: { label: '上游充值', tone: 'success' },
    SUPPLIER_ADJUST: { label: '上游调账', tone: 'info' },
  },
  side: {
    CUSTOMER: { label: '客户侧', tone: 'info' },
    SUPPLIER: { label: '上游侧', tone: 'neutral' },
  },
  finding: {
    OPEN: { label: '待处理', tone: 'danger' },
    ACKNOWLEDGED: { label: '已确认', tone: 'warning' },
    RESOLVED: { label: '已解决', tone: 'success' },
  },
  node: {
    APPLIED: { label: '已生效', tone: 'success' },
    SUPERSEDED: { label: '已被新版本取代', tone: 'neutral' },
    OFFLINE: { label: '离线', tone: 'danger' },
    PENDING: { label: '等待生效', tone: 'warning' },
  },
  release: {
    PENDING: { label: '处理中', tone: 'warning' },
    COMMITTED: { label: '已提交', tone: 'success' },
    ACTIVE: { label: '当前配置', tone: 'success' },
    CHANGED: { label: '之后已变更', tone: 'neutral' },
  },
} satisfies Record<string, Record<string, StatusMeta>>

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

export function statusOptions(domain: StatusDomain, values?: string[]) {
  return (values ?? Object.keys(statuses[domain])).map((value) => ({
    value,
    label: statusMeta(domain, value).label,
  }))
}
