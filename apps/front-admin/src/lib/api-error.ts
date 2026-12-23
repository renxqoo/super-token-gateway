import { AxiosError } from 'axios'

export type ApiErrorInfo = {
  status: number | null
  code: string | null
  message: string
  outcomeUnknown: boolean
  details?: Record<string, unknown>
}

const codeMessages: Record<string, string> = {
  invalid_credentials: '邮箱或密码错误',
  account_disabled: '账号已停用',
  forbidden: '需要超级管理员权限',
  unauthorized: '登录状态已失效，请重新登录',
  session_expired: '会话已过期，请重新登录',
  cannot_modify_self: '不能停用或降级当前登录的管理员账号',
  last_super_admin:
    '系统至少需要保留一名启用中的超级管理员，无法停用或降级最后一个超级管理员',
  invalid_bootstrap_token:
    '初始化令牌无效或缺失，请核对服务端 ADMIN_BOOTSTRAP_TOKEN 配置',
  api_key_revoked: '该 API Key 已被永久吊销，不可重新启用',
  rate_limit_exceeded: '请求过于频繁，请稍后重试',
  immutable_field: '结算币种已锁定，不可修改',
  currency_locked: '该组织已产生账务流水，结算币种已锁定，不可切换',
  currency_exists: '币种代码已存在',
  currency_not_found: '币种不存在',
  currency_in_use: '该币种已被业务数据或平台设置引用，无法删除或修改精度',
  invalid_currency_code: '无效的币种代码（需 3–8 位大写字母）',
  fx_rate_conflict: '相同币种对与生效时间下已存在未作废的汇率版本',
  fx_rate_not_found: '汇率版本不存在',
  fx_rate_already_cancelled: '该汇率版本已作废',
  negative_margin_detected: '客户售价低于当前生效上游成本，将产生负毛利',
  price_version_not_found: '引用的价目版本不存在',
  pricing_modifier_not_found: '调价规则不存在或已删除',
  pricing_override_conflict: '该组织在同一模型与操作下已存在启用中的价格覆盖',
  pricing_override_not_found: '组织价格覆盖不存在或已删除',
  tariff_unavailable: '当前条件下未匹配到可用的价卡或汇率',
  ambiguous_pricing: '当前条件下命中了多条冲突的定价规则',
  invalid_provider_preset: '无效的供应商预设标识',
  missing_base_url: '当前供应商预设必须填写 Base URL',
  channel_not_found: '渠道不存在或已删除',
  channel_key_not_found: '渠道密钥不存在或已删除',
  model_not_found: '模型不存在或已删除',
  route_not_found: '模型路由不存在或已删除',
  order_not_found: '支付订单不存在',
  plan_not_found: '订阅套餐不存在',
  user_not_found: '用户不存在',
  email_already_exists:
    '该邮箱已被注册，请切换为「绑定已有用户」或使用其他邮箱',
  personal_org_already_exists:
    '该登录账号已拥有个人客户账户，如需新增独立结算账户请选择「企业客户」',
  external_customer_cannot_be_promoted:
    '外部客户账号不可直接提升为平台管理员，请在「平台管理员」页签新建专用管理员账号',
  application_already_processed: '该企业开通申请已处理完成，不可重复操作',
  organization_not_found: '组织不存在',
  idempotency_conflict: '幂等键已用于其他操作，请核对后重试',
  validation_error: '提交参数校验未通过',
  insufficient_balance: '余额不足',
  refund_amount_exceeded: '退款金额超出当前可退额度',
  invalid_playground_path: '请求的推理路径或模型标识不受允许',
  gateway_unreachable: '无法连接到上游推理网关',
  csrf_forbidden: '请求来源校验未通过，请刷新页面后重试',
  mail_unavailable: '邮件服务暂不可用',
  ssrf_blocked: '上游地址被 SSRF 安全策略拦截（禁止访问内网或环回地址）',
  no_channel_key: '该渠道尚未配置可用密钥',
  request_log_not_found: '未找到对应的请求日志',
  async_task_not_found: '未找到对应的异步任务',
  async_task_already_resolved: '该异步任务已完成人工复核，不可重复处理',
  async_task_no_charge: '该异步任务无关联扣费记录',
  charge_already_refunded: '该账单费用已全额退还',
  charge_not_found: '未找到关联的扣费记录',
  api_key_not_found: 'API Key 不存在',
  finding_not_found: '异常用量发现记录不存在',
  session_not_found: '会话不存在或已失效',
  allocation_not_found: '成员子配额不存在',
  invalid_date_range: '时间范围无效或超过最大查询跨度',
}

const GENERIC_VALIDATION_MESSAGES = new Set([
  'validation failed',
  'validation_error',
  'invalid input',
  'invalid request',
  'bad request',
])

function formatIssueList(items: unknown[]): string[] {
  const parts: string[] = []
  for (const item of items) {
    if (typeof item === 'string' && item.trim()) {
      parts.push(item.trim())
      continue
    }
    if (typeof item !== 'object' || item === null) continue
    const rec = item as {
      path?: unknown
      field?: unknown
      message?: unknown
    }
    const pathText = Array.isArray(rec.path)
      ? rec.path
          .filter((seg) => typeof seg === 'string' || typeof seg === 'number')
          .join('.')
      : typeof rec.path === 'string'
        ? rec.path.trim()
        : typeof rec.field === 'string'
          ? rec.field.trim()
          : ''
    const msgText = typeof rec.message === 'string' ? rec.message.trim() : ''
    if (pathText && msgText) {
      parts.push(`${pathText}: ${msgText}`)
    } else if (msgText) {
      parts.push(msgText)
    } else if (pathText) {
      parts.push(pathText)
    }
  }
  return parts
}

function formatValidationDetails(
  rawDetails: unknown,
  bodyMessage: string | null
): string | null {
  const parts: string[] = []
  if (Array.isArray(rawDetails)) {
    parts.push(...formatIssueList(rawDetails))
  } else if (typeof rawDetails === 'object' && rawDetails !== null) {
    const rec = rawDetails as Record<string, unknown>
    if (Array.isArray(rec.issues)) {
      parts.push(...formatIssueList(rec.issues))
    } else if (Array.isArray(rec.errors)) {
      parts.push(...formatIssueList(rec.errors))
    } else if (
      typeof rec.fieldErrors === 'object' &&
      rec.fieldErrors !== null &&
      !Array.isArray(rec.fieldErrors)
    ) {
      for (const [field, value] of Object.entries(
        rec.fieldErrors as Record<string, unknown>
      )) {
        if (Array.isArray(value)) {
          const text = value
            .filter((item): item is string => typeof item === 'string')
            .map((item) => item.trim())
            .filter(Boolean)
            .join(', ')
          if (text) parts.push(`${field}: ${text}`)
        } else if (typeof value === 'string' && value.trim()) {
          parts.push(`${field}: ${value.trim()}`)
        }
      }
    } else {
      for (const [field, value] of Object.entries(rec)) {
        if (typeof value === 'string' && value.trim()) {
          parts.push(`${field}: ${value.trim()}`)
        } else if (Array.isArray(value)) {
          const nested = formatIssueList(value).join(', ')
          if (nested) parts.push(`${field}: ${nested}`)
        } else if (typeof value === 'number' || typeof value === 'boolean') {
          parts.push(`${field}: ${String(value)}`)
        }
      }
    }
  }
  if (parts.length > 0) {
    return parts.slice(0, 5).join('；')
  }
  const trimmedMessage = bodyMessage?.trim() ?? ''
  if (
    trimmedMessage &&
    !GENERIC_VALIDATION_MESSAGES.has(trimmedMessage.toLowerCase())
  ) {
    return trimmedMessage
  }
  return null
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
  const rawDetails =
    typeof details === 'object' && details !== null ? details : undefined
  const parsedDetails =
    rawDetails !== undefined
      ? Array.isArray(rawDetails)
        ? { issues: rawDetails }
        : (rawDetails as Record<string, unknown>)
      : undefined
  return {
    code: typeof code === 'string' && code ? code : null,
    message: typeof message === 'string' && message ? message : null,
    rawDetails,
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
  const body = readErrorBody(error.response?.data)
  const code = body?.code ?? null
  const fallback =
    status === null ? '无法连接到服务器' : `请求失败（HTTP ${status}）`
  let message = (code && codeMessages[code]) || body?.message || fallback
  if (code === 'validation_error') {
    const detailText = formatValidationDetails(
      body?.rawDetails,
      body?.message ?? null
    )
    if (detailText) {
      message = `${codeMessages.validation_error}：${detailText}`
    }
  } else if (code === 'rate_limit_exceeded') {
    const retryAfterSec = readRetryAfterSec(
      body?.details,
      error.response?.headers
    )
    if (retryAfterSec !== null) {
      message = `请求过于频繁，请 ${retryAfterSec} 秒后重试`
    }
  }
  return {
    status,
    code,
    message,
    outcomeUnknown:
      status === null || (status >= 500 && code !== 'mail_unavailable'),
    ...(body?.details !== undefined ? { details: body.details } : {}),
  }
}
