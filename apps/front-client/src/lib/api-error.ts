import { AxiosError } from 'axios'

type ApiErrorInfo = {
  status: number | null
  code: string | null
  message: string
  outcomeUnknown: boolean
}

const codeMessages: Record<string, string> = {
  invalid_credentials: '邮箱/用户名或密码错误',
  invalid_password: '当前密码不正确',
  too_many_attempts: '尝试次数过多，请稍后再试',
  email_exists: '该邮箱已有账号',
  mail_unavailable: '邮件服务未配置或暂不可用',
  gateway_unavailable: '网关暂不可用',
  gateway_incompatible_api: '网关与控制台版本不匹配，请联系管理员更新服务',
  gateway_timeout: '网关响应超时',
  invalid_refresh_token: '登录已过期，请重新登录',
  account_suspended: '账号已停用',
  last_owner: '企业必须保留至少一名可用的所有者',
  last_platform_admin: '平台必须保留至少一名可用的管理员',
  activation_required: '该用户尚未激活账号，不能修改状态',
  channel_secret_pending: '渠道密钥尚未同步，请重新填写 API Key 后提交',
  stale_revision: '数据已被更新，请刷新后重试',
  currency_mismatch: '币种与计费账户不一致',
  payment_amount_out_of_range: '充值金额超出允许范围，请刷新后重新填写',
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
