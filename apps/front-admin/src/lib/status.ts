export type Tone = 'success' | 'warning' | 'danger' | 'info' | 'neutral'

type StatusMeta = { label: string; tone: Tone }

const statuses = {
  sync: {
    PENDING: { label: '待同步', tone: 'warning' },
    SYNCED: { label: '已同步', tone: 'success' },
    FAILED: { label: '同步失败', tone: 'danger' },
    CONFLICT: { label: '同步冲突', tone: 'danger' },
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
  application: {
    PENDING: { label: '待审批', tone: 'warning' },
    OPENING: { label: '开通中', tone: 'info' },
    OPEN: { label: '已开通', tone: 'success' },
    COMPLETED: { label: '已完成', tone: 'success' },
    EXPIRED: { label: '已过期', tone: 'danger' },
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
  allocation: {
    ACTIVE: { label: '生效中', tone: 'success' },
    DEPLETED: { label: '已用完', tone: 'neutral' },
    REVOKED: { label: '已收回', tone: 'neutral' },
    EXPIRED: { label: '已过期', tone: 'danger' },
  },
  upstream: {
    ACTIVE: { label: '已启用', tone: 'success' },
    DISABLED: { label: '已停用', tone: 'neutral' },
    RECONCILE_REQUIRED: { label: '需要对账', tone: 'danger' },
  },
  channelHealth: {
    CLOSED: { label: '未熔断', tone: 'neutral' },
    HEALTHY: { label: '健康', tone: 'success' },
    SLOW_START: { label: '慢启动恢复', tone: 'info' },
    DEGRADED: { label: '降级', tone: 'warning' },
    DEWEIGHTED: { label: '人工降权', tone: 'warning' },
    COOLDOWN: { label: '冷却中', tone: 'warning' },
    HALF_OPEN: { label: '恢复探测', tone: 'warning' },
    DRAINED: { label: '人工排空', tone: 'neutral' },
    DISABLED: { label: '已停用', tone: 'neutral' },
    OPEN: { label: '已熔断', tone: 'danger' },
  },
  failureKind: {
    connect_error: { label: '连接失败', tone: 'danger' },
    supplier_funding_failed: { label: '上游余额不足', tone: 'danger' },
    upstream_quota_depleted: { label: '上游额度耗尽', tone: 'danger' },
    auth_error: { label: '鉴权失败', tone: 'danger' },
    rate_limited_429: { label: '限流 (429)', tone: 'warning' },
    channel_saturated: { label: '并发饱和', tone: 'warning' },
    upstream_5xx: { label: '上游 5xx', tone: 'danger' },
    logical_stream_error: { label: '流内逻辑错误', tone: 'danger' },
    first_content_timeout: { label: '首字超时', tone: 'warning' },
    stream_interrupted: { label: '流式中断', tone: 'warning' },
    client_error: { label: '客户端错误', tone: 'neutral' },
    client_aborted: { label: '客户端取消', tone: 'neutral' },
    customer_budget_rejected: { label: '客户预算拒绝', tone: 'neutral' },
    moderation_blocked: { label: '审核拦截', tone: 'neutral' },
  },
  healthEventSeverity: {
    info: { label: '信息', tone: 'info' },
    warn: { label: '告警', tone: 'warning' },
    critical: { label: '严重', tone: 'danger' },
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
    UNKNOWN: { label: '待对账', tone: 'danger' },
    CONFLICT: { label: '冲突', tone: 'danger' },
  },
  receipt: {
    PENDING: { label: '待入账', tone: 'warning' },
    APPLIED: { label: '已应用', tone: 'success' },
    REVIEW: { label: '待复核', tone: 'danger' },
    DISMISSED: { label: '已驳回', tone: 'neutral' },
  },
  ledgerEntryKind: {
    SETTLE: { label: '请求结算', tone: 'success' },
    SUPPLIER_COST: { label: '上游成本', tone: 'info' },
    CREDIT: { label: '钱包入账', tone: 'success' },
    REFUND: { label: '费用退款', tone: 'warning' },
    TRANSFER: { label: '资金划转', tone: 'info' },
    ADJUST: { label: '账务调账', tone: 'info' },
    EXPIRE: { label: '额度过期', tone: 'neutral' },
    DEBT_COLLECT: { label: '欠款抵扣', tone: 'info' },
    SUPPLIER_RECHARGE: { label: '上游充值', tone: 'success' },
    SUPPLIER_ADJUST: { label: '上游调账', tone: 'info' },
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
  pointOrder: {
    PENDING: { label: '待支付', tone: 'neutral' },
    EXPIRED: { label: '已过期', tone: 'neutral' },
    PAID: { label: '待入账', tone: 'warning' },
    CREDITED: { label: '已入账', tone: 'success' },
    PAYMENT_REVIEW: { label: '付款待核对', tone: 'danger' },
    REFUNDED: { label: '已原路退款', tone: 'info' },
    ATTENTION: { label: '待处理', tone: 'warning' },
  },
  pointRefund: {
    DEBITING: { label: '正在锁定积分', tone: 'warning' },
    READY: { label: '等待渠道退款', tone: 'warning' },
    REFUNDED: { label: '退款已确认', tone: 'success' },
    RESTORING: { label: '正在恢复积分', tone: 'warning' },
    CANCELED: { label: '已取消并恢复积分', tone: 'neutral' },
    REJECTED: { label: '可退积分不足', tone: 'danger' },
  },
  rateVersion: {
    ACTIVE: { label: '当前生效', tone: 'success' },
    SCHEDULED: { label: '待生效', tone: 'info' },
    SUPERSEDED: { label: '已被替代', tone: 'neutral' },
    EXPIRED: { label: '已到期', tone: 'neutral' },
    CANCELLED: { label: '已撤销', tone: 'neutral' },
  },
} satisfies Record<string, Record<string, StatusMeta>>

export type StatusDomain = keyof typeof statuses

export function statusMeta(domain: StatusDomain, value: string): StatusMeta {
  const entries: Record<string, StatusMeta> = statuses[domain]
  return Object.hasOwn(entries, value)
    ? entries[value]
    : { label: value, tone: 'neutral' }
}

export function statusOptions(domain: StatusDomain, values?: string[]) {
  return (values ?? Object.keys(statuses[domain])).map((value) => ({
    value,
    label: statusMeta(domain, value).label,
  }))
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

const reconciliationReasons: Record<string, string> = {
  usage_missing: '缺少上游用量',
  usage_incomplete: '上游用量不完整',
  usage_invalid: '上游用量无效',
  usage_conflict: '上游用量存在冲突',
  response_body_limit: '上游响应超过网关字节上限',
  upstream_outcome_unobserved: '未确认上游终态',
  upstream_fee_unconfirmed: '未确认上游费用',
  ledger_commit_unconfirmed: '未确认账务提交结果',
  hold_expired: '预扣超期，缺少结算记录',
}

export function reconciliationReasonLabel(
  reason: string | null | undefined,
  fallback = '—'
): string {
  return reason ? (reconciliationReasons[reason] ?? reason) : fallback
}

const receiptRejectionLabels: Record<string, string> = {
  receipt_conflict: '凭证冲突：该调用或凭证号已存在不一致的记录',
  identity_conflict: '调用标识与系统预扣记录不匹配，请核对账户、渠道与币种',
  match_evidence_required: '上游未返回请求 ID，请填写匹配说明以证明对应关系',
  invalid_supplier_cost: '上游成本金额格式无效',
}

export function receiptRejectionMessage(status: string): string {
  const detail = receiptRejectionLabels[status]
  return detail ? `${detail}（${status}）` : `对账凭证被拒绝（${status}）`
}
