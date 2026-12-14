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
  channel_verification_required: '渠道配置已变化或验证未通过，请重新测试后启用',
  balance_query_unconfigured: '请先配置使用渠道凭据的上游余额查询',
  stale_revision: '数据已被更新，请刷新后重试',
  model_already_exists: '模型名称已存在，请打开该模型进行编辑',
  invalid_route_operations:
    '路由与模型开放的 API 不匹配，请检查渠道协议与路由操作范围',
  catalog_revision_changed: '目录在校验期间已更新，请刷新后重试',
  insufficient_balance: '可用余额不足或有未清欠款',
  wallet_frozen: '钱包已冻结',
  account_disabled: '账户、所属组织或用户已停用',
  idempotency_conflict: '该参考号已用于另一笔操作，请核对原记录',
  currency_mismatch: '币种与计费账户不一致',
  currency_exists: '币种代码已存在',
  currency_not_found: '币种已删除或不存在',
  payment_time_in_future: '付款时间晚于当前时间，请核对渠道记录',
  payment_amount_mismatch:
    '实付币种或金额与报价不符，已按异常付款保存，请原路退回',
  payment_outside_quote_window:
    '付款时间不在报价有效期内，已按异常付款保存，请原路退回',
  payment_duplicate: '订单已有付款，本笔已按重复付款保存，请原路退回',
  payment_receipt_conflict: '该交易号已按不同的金额或时间登记过',
  payment_reference_conflict: '该交易号已用于其他订单或付款记录',
  points_not_credited: '订单积分尚未入账，不能发起退款',
  refund_window_closed: '已超过付款后 7 天的退款期限',
  refund_amount_exceeded: '退款金额超过订单当前可退金额',
  refund_in_progress: '订单已有处理中的退款',
  refund_conflict: '退款记录或渠道凭证与已登记的内容冲突',
  refund_receipt_mismatch: '退款币种或金额与应退金额不符',
  credit_retry_unavailable:
    '订单当前没有可重试的入账，请刷新后按订单状态处理；同号发放冲突需人工核对账本',
  bonus_credit_pending: '赠送积分尚未发放，请先重试发放赠送积分再发起退款',
  enterprise_bonus_allocated:
    '该订单仍有未消费的赠送积分分配在企业成员名下，请先收回成员额度后再发起退款',
  wallet_balance_limit_exceeded: '钱包超出余额上限，请调高上限后重试',
  uncredited_refund_conflict: '该付款不能登记原路退款或已登记过不同的退款',
  settlement_conflict: '订单已登记不同的渠道结算，或尚未确认付款',
  invalid_settlement_time: '渠道结算时间不能早于付款时间或晚于当前时间',
  fx_rate_version_conflict: '版本状态已变化或生效时间冲突，请刷新后重试',
  fx_rate_unchanged: '当前版本已使用相同兑换比例和有效期，无需重复保存',
  points_anchor_unavailable: '该付款币种尚未配置生效的锚定价',
  points_credit_unsupported: '积分账户为预付账户，不支持授信',
  custom_package_conflict:
    '该付款币种已有开放购买的自定义金额商品，请先停售原商品',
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
