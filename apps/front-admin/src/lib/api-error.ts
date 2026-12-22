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
  const body = readErrorBody(error.response?.data)
  const code = body?.code ?? null
  const fallback =
    status === null ? '无法连接到服务器' : `请求失败（HTTP ${status}）`
  return {
    status,
    code,
    message: (code && codeMessages[code]) || body?.message || fallback,
    outcomeUnknown:
      status === null || (status >= 500 && code !== 'mail_unavailable'),
    ...(body?.details !== undefined ? { details: body.details } : {}),
  }
}
