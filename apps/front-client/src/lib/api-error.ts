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
  validation_error: '提交参数校验未通过',
  email_already_registered: '该邮箱已注册',
  invalid_referral_code: '邀请码无效',
  account_disabled: '账号已被停用',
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
}

function readErrorBody(data: unknown) {
  if (typeof data !== 'object' || data === null || !('error' in data))
    return null
  const { error } = data
  if (typeof error !== 'object' || error === null) return null
  const { code, message } = error as { code?: unknown; message?: unknown }
  return {
    code: typeof code === 'string' && code ? code : null,
    message: typeof message === 'string' && message ? message : null,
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
  if (
    code === 'invalid_credentials' &&
    body?.message?.toLowerCase().includes('current password')
  ) {
    message = codeMessages.invalid_current_password!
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
