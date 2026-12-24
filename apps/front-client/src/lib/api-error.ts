import { AxiosError } from 'axios'

type ApiErrorInfo = {
  status: number | null
  code: string | null
  message: string
  outcomeUnknown: boolean
}

const codeMessages: Record<string, string> = {
  invalid_credentials: '邮箱或密码错误',
  invalid_current_password: '当前密码不正确',
  current_password_required: '修改密码时必须填写当前密码',
  empty_profile_update: '请填写名称或新密码后再保存',
  validation_error: '提交参数校验未通过',
  email_already_registered: '该邮箱已注册',
  invalid_referral_code: '邀请码无效',
  account_disabled: '账号已被停用',
  user_not_found: '用户不存在',
  unauthorized: '登录状态已失效，请重新登录',
  forbidden: '当前组织权限不足',
  csrf_forbidden: '来源校验未通过，请刷新页面重试',
  immutable_field: '该字段在创建后不可修改',
  currency_locked:
    '该组织已产生账务流水、订单或订阅记录，结算币种已锁定无法修改',
  unsupported_currency: '不支持该结算币种',
  currency_disabled: '该币种暂未开放作为结算币种',
  currency_not_found: '未找到该币种',
  fx_rate_unavailable: '当前币种对暂未配置有效汇率，请更换支付法币或联系管理员',
  api_key_revoked: '已吊销的 API Key 不可重新启用',
  api_key_not_found: '未找到该 API Key',
  invalid_api_key: 'API Key 无效、已停用或不属于当前组织',
  gateway_unreachable: '无法连接到推理网关，请稍后重试',
  cannot_demote_sole_owner: '组织必须保留至少一名所有者',
  cannot_remove_sole_owner: '无法移除组织的唯一所有者',
  invitation_not_found: '邀请令牌无效或不存在',
  invitation_expired: '该邀请已过期',
  invitation_already_accepted: '该邀请已被接受',
  redeem_code_not_found: '兑换码不存在',
  redeem_code_expired: '兑换码已过期',
  redeem_code_exhausted: '兑换码使用次数已用尽',
  redeem_code_already_claimed: '当前组织已领取过该兑换码',
  currency_mismatch: '结算币种与当前组织不匹配',
  oauth_provider_unconfigured: '该第三方登录方式暂未配置',
  oauth_unverified_email: '第三方账号缺少已验证的邮箱',
  invalid_date_range: '查询时间范围无效',
  ssrf_blocked:
    'Webhook 地址被安全策略拦截（仅允许公开 HTTPS 地址，禁止内网或环回地址）',
  webhook_url_missing: '当前告警规则未配置 Webhook URL，无法发送测试通知',
  alert_rule_not_found: '未找到该告警规则',
  request_log_not_found: '未找到该请求日志记录',
  session_not_found: '未找到该登录会话或已过期',
  member_not_found: '指定成员不属于当前组织',
  allocation_not_found: '未找到该成员配额记录',
  allocation_exceeds_budget: '分配额度超出限制',
  allocation_below_spent: '新配额不能低于成员已使用金额',
  allocation_revoked: '该成员配额已吊销，无法修改',
  personal_org_single_owner: '个人工作空间仅支持单一所有者',
  org_ip_not_allowed:
    '当前来访 IP 不在该组织的控制台白名单内，请切换至办公网络或联系平台管理员紧急解锁',
  ip_allowlist_self_lockout:
    '当前来访 IP 未包含在白名单中，为防止自锁已拒绝开启控制台白名单拦截',
  ip_allowlist_empty: '请先至少添加一条合法 IP/CIDR，再开启控制台白名单拦截',
  invalid_cidr: 'IP 白名单格式无效，请填写合法的 IPv4/IPv6 地址或 CIDR 网段',
  ip_not_allowed: '当前来源 IP 不在允许访问的白名单范围内',
  ip_auth_blocked: '该 IP 鉴权失败次数过多，已被临时封禁，请稍后重试',
  ip_rate_limit_exceeded: '该 IP 请求频率超限，请稍后重试',
  enterprise_approval_required: '当前开通组织账户需提交申请由平台管理员审核',
  enterprise_self_service_disabled:
    '当前仅支持由平台管理员在后台直接开通组织账户，请联系客服或销售',
  duplicate_pending_application: '您已提交过同名组织的待审核申请，请勿重复提交',
  too_many_pending_applications:
    '同时待审核的组织申请数量已达上限（最多 3 条）',
  application_not_found: '未找到对应的组织开通申请',
  application_already_processed: '该组织开通申请已处理，无法重复操作',
  email_verification_required: '请先完成邮箱验证后再继续操作',
  api_key_disabled_by_platform_admin:
    '该 API Key 已被平台管理员停用，无法自行重新启用，请联系平台客服',
  rate_limit_exceeded: '请求过于频繁，请稍后重试',
  invalid_reset_token: '密码重置链接无效或已被使用',
  reset_token_expired: '密码重置链接已过期，请重新发起重置',
  invalid_verify_token: '邮箱验证链接无效或已被使用',
  verify_token_expired: '邮箱验证链接已过期，请重新发送验证邮件',
  email_already_verified: '该邮箱已完成验证，无需重复验证',
  already_member: '该用户已是当前组织成员',
  invitation_already_pending: '该邮箱已存在待处理的组织邀请',
  cannot_unlink_last_login_method:
    '无法解绑最后一个登录方式，请先设置密码或绑定其他第三方账号',
  member_key_creation_disabled:
    '当前组织已禁止普通成员自行创建 API Key，请联系组织管理员',
  member_suspended: '您在当前组织的访问权限已被暂停，请联系组织管理员',
  cannot_suspend_self: '不能暂停自己的组织成员权限',
  slug_already_taken: '该唯一标识（Slug）已被占用，请更换后重试',
  self_referral_forbidden: '不能使用自己组织的推荐码',
  subscription_not_active: '该订阅当前未处于生效状态',
  subscription_not_found: '未找到对应的订阅记录',
  async_task_not_cancellable: '当前异步任务状态不支持取消',
  invoice_already_void: '该发票已作废，不可重复操作',
  invoice_not_found: '未找到对应的发票记录',
  mail_already_sent: '该邮件已投递成功，无需重试',
  mail_job_not_found: '未找到对应的邮件投递记录',
  redeem_code_already_expired: '该兑换码已过期',
  max_uses_below_used_count: '最大使用次数不能小于已领取次数',
  user_disabled: '该用户账号已被停用',
  transaction_not_found: '未找到对应的账本流水记录',
  override_not_found: '未找到对应的限流或定价覆盖记录',
  async_task_not_found: '未找到对应的异步任务',
  invalid_playground_path: '请求的推理路径或模型标识不受允许',
  model_not_found: '未找到对应的模型',
  oauth_account_not_found: '未找到对应的第三方绑定账号',
  organization_not_found: '组织不存在或无权访问',
}

function readRetryAfterSec(
  details: Record<string, unknown> | undefined,
  headers: unknown
): number | null {
  const fromDetails = details?.retry_after_sec
  if (
    typeof fromDetails === 'number' &&
    Number.isFinite(fromDetails) &&
    fromDetails > 0
  ) {
    return Math.ceil(fromDetails)
  }
  if (typeof fromDetails === 'string' && fromDetails.trim()) {
    const parsed = Number(fromDetails.trim())
    if (Number.isFinite(parsed) && parsed > 0) return Math.ceil(parsed)
  }
  if (typeof headers === 'object' && headers !== null) {
    const raw = (headers as Record<string, unknown>)['retry-after']
    if (typeof raw === 'string' && raw.trim()) {
      const parsed = Number(raw.trim())
      if (Number.isFinite(parsed) && parsed > 0) return Math.ceil(parsed)
    }
  }
  return null
}

function readErrorBody(data: unknown) {
  if (typeof data !== 'object' || data === null || !('error' in data))
    return null
  const { error } = data
  if (typeof error !== 'object' || error === null) return null
  const { code, message, details } = error as {
    code?: unknown
    message?: unknown
    details?: unknown
  }
  const parsedDetails =
    typeof details === 'object' && details !== null && !Array.isArray(details)
      ? (details as Record<string, unknown>)
      : undefined
  return {
    code: typeof code === 'string' && code ? code : null,
    message: typeof message === 'string' && message ? message : null,
    details: parsedDetails,
  }
}

export function describeError(error: unknown): ApiErrorInfo {
  if (!(error instanceof AxiosError)) {
    return {
      status: null,
      code: null,
      message:
        error instanceof Error && error.message ? error.message : '操作失败',
      outcomeUnknown: false,
    }
  }
  const status = error.response?.status ?? null
  let rawData: unknown = error.response?.data
  if (typeof rawData === 'string') {
    try {
      rawData = JSON.parse(rawData)
    } catch {
      rawData = undefined
    }
  }
  const body = readErrorBody(rawData)
  const code = body?.code ?? null
  const fallback =
    status === null ? '无法连接到服务器' : `请求失败（HTTP ${status}）`
  let message = (code && codeMessages[code]) || body?.message || fallback
  if (code === 'rate_limit_exceeded') {
    const retryAfterSec = readRetryAfterSec(
      body?.details,
      error.response?.headers
    )
    if (retryAfterSec !== null) {
      message = `请求过于频繁，请 ${retryAfterSec} 秒后重试`
    }
  } else if (code === 'validation_error' && body?.message) {
    const raw = body.message.trim()
    if (/must match pattern|invalid format|invalid string/i.test(raw)) {
      message = '提交参数格式不符合要求，请核对后重试'
    } else if (/to date must be on or after from date/i.test(raw)) {
      message = '结束日期不能早于开始日期'
    } else if (/[\u4e00-\u9fff]/.test(raw)) {
      message = raw
    } else {
      message = '提交参数校验未通过，请检查输入格式'
    }
  }
  return {
    status,
    code,
    message,
    outcomeUnknown: status === null || status >= 500,
  }
}
