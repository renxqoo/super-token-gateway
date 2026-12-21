import { AxiosError } from 'axios'

type ApiErrorInfo = {
  status: number | null
  code: string | null
  message: string
  outcomeUnknown: boolean
}

const codeMessages: Record<string, string> = {
  invalid_credentials: '邮箱或密码错误',
  account_disabled: '账号已停用',
  forbidden: '需要超级管理员权限',
  unauthorized: '登录状态已失效，请重新登录',
  session_expired: '会话已过期，请重新登录',
  cannot_modify_self: '不能停用或降级当前登录的管理员账号',
  immutable_field: '结算币种已锁定，不可修改',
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
  }
}
