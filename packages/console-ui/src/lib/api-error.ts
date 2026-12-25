import { AxiosError } from 'axios'
import {
  extractStructuredIssues,
  FIELD_LABELS,
  formatValidationDetails,
  localizeStructuredIssue,
  translateFieldName,
  type ValidationIssue,
} from './api-error-validation'

export { FIELD_LABELS, type ValidationIssue }

export type ApiErrorInfo = {
  status: number | null
  code: string | null
  message: string
  outcomeUnknown: boolean
  details?: Record<string, unknown>
}

export type ParsedApiError = ApiErrorInfo

export class ApiError extends Error {
  readonly status: number | null
  readonly code: string | null
  readonly outcomeUnknown: boolean
  readonly details?: Record<string, unknown>

  constructor(info: ApiErrorInfo) {
    super(info.message)
    this.name = 'ApiError'
    this.status = info.status
    this.code = info.code
    this.outcomeUnknown = info.outcomeUnknown
    if (info.details !== undefined) {
      this.details = info.details
    }
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError
}

export const BASE_CODE_MESSAGES: Readonly<Record<string, string>> = {
  invalid_credentials: '邮箱或密码错误',
  invalid_current_password: '当前密码不正确',
  current_password_required: '修改密码时必须填写当前密码',
  empty_profile_update: '请填写名称或新密码后再保存',
  account_disabled: '账号已停用',
  forbidden: '权限不足',
  unauthorized: '登录状态已失效，请重新登录',
  session_expired: '会话已过期，请重新登录',
  cannot_modify_self: '不能停用或降级当前登录的管理员账号',
  last_super_admin:
    '系统至少需要保留一名启用中的超级管理员，无法停用或降级最后一个超级管理员',
  invalid_bootstrap_token:
    '初始化令牌无效或缺失，请核对服务端 ADMIN_BOOTSTRAP_TOKEN 配置',
  bootstrap_token_required:
    '生产环境初始化前需先在服务端配置 ADMIN_BOOTSTRAP_TOKEN 环境变量',
  api_key_revoked: '该 API Key 已被永久吊销，不可重新启用',
  api_key_not_found: 'API Key 不存在',
  invalid_api_key: 'API Key 无效、已停用或不属于当前组织',
  api_key_disabled_by_platform_admin:
    '该 API Key 已被平台管理员停用，无法自行重新启用',
  rate_limit_exceeded: '请求过于频繁，请稍后重试',
  conflict: '资源已存在或状态冲突，请刷新后重试',
  invalid_input: '请求参数格式或取值范围无效',
  invalid_json: '请求体 JSON 格式无效',
  invalid_uuid: '标识 UUID 格式无效',
  reference_error: '引用的关联资源不存在',
  constraint_violation: '提交数据不满足约束条件',
  internal_error: '服务端内部错误，请稍后重试',
  immutable_field: '该字段在创建后不可修改',
  currency_locked:
    '该组织已产生账务流水、订单或订阅记录，结算币种已锁定，不可修改',
  currency_exists: '币种代码已存在',
  currency_not_found: '币种不存在',
  currency_in_use: '该币种已被业务数据或平台设置引用，无法删除或修改精度',
  invalid_currency: '无效的币种',
  invalid_currency_code: '无效的币种代码（需 3–8 位大写字母）',
  unsupported_currency: '不支持该结算币种',
  currency_disabled: '该币种暂未开放作为结算币种',
  currency_mismatch: '结算币种与当前组织不匹配',
  fx_rate_unavailable: '当前币种对暂未配置有效汇率，请更换支付法币或联系管理员',
  fx_rate_conflict: '相同币种对与生效时间下已存在未作废的汇率版本',
  fx_rate_not_found: '汇率版本不存在',
  fx_rate_already_cancelled: '该汇率版本已作废',
  negative_margin_detected: '客户售价低于当前生效上游成本，将产生负毛利',
  price_version_not_found: '引用的价目版本不存在',
  price_version_already_cancelled: '该预约价目已撤销，不可重复操作',
  price_version_already_effective:
    '该价目版本已到达生效时间，不可撤销或修订，请通过「调价」发布新版本或「停用价卡」处理',
  price_version_not_yet_effective:
    '该价目版本尚未生效，请使用「修改预约」或「撤销预约」',
  price_version_already_retired: '该价目版本已停用，不可重复操作',
  price_version_superseded: '该价目版本已被更新的生效版本替代，无需停用',
  price_version_inactive:
    '引用的价目版本已撤销或已停用，不可绑定至调价规则或专属覆盖',
  price_version_referenced_by_active_rule:
    '该价目版本正被启用中的调价规则或客户专属覆盖引用，请先停用对应规则后再操作',
  supplier_price_required_by_cost_plus:
    '存在生效中或待生效的成本加成（cost_plus）客户公式价卡依赖该上游成本价卡，请先停用相关客户公式价卡后再操作',
  immutable_pricing_scope:
    '修订预约价目时不可修改模型、操作、侧别或币种，请改用「另存为其他币种/操作」',
  invalid_effective_from: '预约生效时间必须晚于当前时间',
  invalid_effective_to: '预约停用时间必须晚于当前时间且晚于生效起点',
  pricing_modifier_not_found: '调价规则不存在或已删除',
  pricing_override_conflict: '该组织在同一模型与操作下已存在启用中的价格覆盖',
  pricing_override_not_found: '组织价格覆盖不存在或已删除',
  tariff_unavailable: '当前条件下未匹配到可用的价卡或汇率',
  ambiguous_pricing: '当前条件下命中了多条冲突的定价规则',
  invalid_provider_preset: '无效的供应商预设标识',
  missing_base_url: '当前供应商预设必须填写 Base URL',
  channel_not_found: '渠道不存在或已删除',
  channel_key_not_found: '渠道密钥不存在或已删除',
  no_channel_key: '该渠道尚未配置可用密钥',
  model_not_found: '模型不存在或已删除',
  route_not_found: '模型路由不存在或已删除',
  order_not_found: '支付订单不存在',
  plan_not_found: '订阅套餐不存在',
  user_not_found: '用户不存在',
  user_disabled: '该用户账号已被停用',
  email_already_exists:
    '该邮箱已被注册，请切换为「绑定已有用户」或使用其他邮箱',
  email_already_registered: '该邮箱已被注册',
  invalid_referral_code: '邀请码无效',
  personal_org_already_exists:
    '该登录账号已拥有个人客户账户，如需新增独立结算账户请选择「组织客户」',
  external_customer_cannot_be_promoted:
    '外部客户账号不可直接提升为平台管理员，请在「平台管理员」页签新建专用管理员账号',
  enterprise_approval_required: '当前开通组织账户需提交申请由平台管理员审核',
  enterprise_self_service_disabled:
    '当前仅支持由平台管理员在后台直接开通组织账户，请联系客服或销售',
  duplicate_pending_application: '您已提交过同名组织的待审核申请，请勿重复提交',
  too_many_pending_applications:
    '同时待审核的组织申请数量已达上限（最多 3 条）',
  application_not_found: '未找到对应的组织开通申请',
  application_already_processed: '该组织开通申请已处理完成，不可重复操作',
  organization_not_found: '组织不存在或无权访问',
  idempotency_conflict: '幂等键已用于其他操作，请核对后重试',
  validation_error: '提交参数校验未通过',
  insufficient_balance: '余额不足',
  refund_amount_exceeded: '退款金额超出当前可退额度',
  invalid_playground_path: '请求的推理路径或模型标识不受允许',
  gateway_unreachable: '无法连接到推理网关，请稍后重试',
  csrf_forbidden: '请求来源校验未通过，请刷新页面后重试',
  mail_unavailable: '邮件服务暂不可用',
  ssrf_blocked: '目标地址被 SSRF 安全策略拦截（禁止访问内网或环回地址）',
  webhook_url_missing: '当前告警规则未配置 Webhook URL，无法发送测试通知',
  alert_rule_not_found: '未找到该告警规则',
  request_log_not_found: '未找到对应的请求日志',
  async_task_not_found: '未找到对应的异步任务',
  async_task_already_resolved: '该异步任务已完成人工复核，不可重复处理',
  async_task_no_charge: '该异步任务无关联扣费记录',
  async_task_not_cancellable: '当前异步任务状态不支持取消',
  charge_already_refunded: '该账单费用已全额退还',
  charge_not_found: '未找到关联的扣费记录',
  finding_not_found: '异常用量发现记录不存在',
  session_not_found: '会话不存在或已失效',
  allocation_not_found: '成员子配额不存在',
  allocation_exceeds_budget: '分配额度超出限制',
  allocation_below_spent: '新配额不能低于成员已使用金额',
  allocation_revoked: '该成员配额已吊销，无法修改',
  invalid_date_range: '时间范围无效或超过最大查询跨度',
  email_verification_required: '请先完成邮箱验证后再继续操作',
  invalid_reset_token: '密码重置链接无效或已被使用',
  reset_token_expired: '密码重置链接已过期，请重新发起重置',
  invalid_verify_token: '邮箱验证链接无效或已被使用',
  verify_token_expired: '邮箱验证链接已过期，请重新发送验证邮件',
  email_already_verified: '该邮箱已完成验证，无需重复操作',
  already_member: '该用户已是当前组织成员',
  invitation_already_pending: '该邮箱已存在待处理的组织邀请',
  invitation_already_accepted: '该组织邀请已被接受',
  invitation_expired: '该邀请已过期',
  invitation_not_found: '组织邀请不存在或已失效',
  member_not_found: '指定成员不属于当前组织',
  cannot_unlink_last_login_method:
    '无法解绑最后一个登录方式，请先设置密码或绑定其他登录方式',
  member_key_creation_disabled: '当前组织已禁止普通成员自行创建 API Key',
  member_suspended: '该成员在当前组织的访问权限已被暂停',
  cannot_suspend_self: '不能暂停自己的组织成员权限',
  slug_already_taken: '该唯一标识（Slug）已被占用，请更换后重试',
  self_referral_forbidden: '不能使用自己组织的推荐码',
  subscription_not_active: '该订阅当前未处于生效状态',
  subscription_not_found: '未找到对应的订阅记录',
  cannot_demote_sole_owner: '组织必须保留至少一名所有者，无法降级唯一所有者',
  cannot_remove_sole_owner: '组织必须保留至少一名所有者，无法移除唯一所有者',
  personal_org_single_owner: '个人工作空间仅支持单一所有者',
  invoice_already_void: '该发票已作废，不可重复操作',
  invoice_not_found: '未找到对应的发票记录',
  mail_already_sent: '该邮件已投递成功，无需重试',
  mail_job_not_found: '未找到对应的邮件投递记录',
  redeem_code_not_found: '未找到对应的兑换码',
  redeem_code_expired: '兑换码已过期',
  redeem_code_already_expired: '该兑换码已过期',
  redeem_code_exhausted: '兑换码使用次数已用尽',
  redeem_code_already_claimed: '当前组织已领取过该兑换码',
  max_uses_below_used_count: '最大使用次数不能小于已领取次数',
  oauth_provider_unconfigured: '该第三方登录方式暂未配置',
  oauth_unverified_email: '第三方账号缺少已验证的邮箱',
  oauth_account_not_found: '未找到对应的第三方绑定账号',
  org_ip_not_allowed:
    '当前来访 IP 不在该组织的控制台白名单内，请切换至办公网络或联系平台管理员紧急解锁',
  ip_allowlist_self_lockout:
    '当前来访 IP 未包含在白名单中，为防止自锁已拒绝开启控制台白名单拦截',
  ip_allowlist_empty: '请先至少添加一条合法 IP/CIDR，再开启控制台白名单拦截',
  invalid_cidr: 'IP 白名单格式无效，请填写合法的 IPv4/IPv6 地址或 CIDR 网段',
  ip_not_allowed: '当前来源 IP 不在允许访问的白名单范围内',
  ip_auth_blocked: '该 IP 鉴权失败次数过多，已被临时封禁，请稍后重试',
  ip_rate_limit_exceeded: '该 IP 请求频率超限，请稍后重试',
  transaction_not_found: '未找到对应的账本流水记录',
  override_not_found: '未找到对应的限流或定价覆盖记录',
  upstream_model_required: '执行最小对话探活前请先指定上游模型 ID',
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

function parseRawResponseData(data: unknown): unknown {
  if (typeof data !== 'string') return data
  const trimmed = data.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null
  try {
    return JSON.parse(trimmed) as unknown
  } catch {
    return null
  }
}

function readErrorBody(rawData: unknown) {
  const data = parseRawResponseData(rawData)
  if (typeof data !== 'object' || data === null || !('error' in data)) {
    return null
  }
  const { error } = data as { error?: unknown }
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

export function getFieldErrors(
  error: unknown,
  extraFieldLabels?: Readonly<Record<string, string>>
): Record<string, string[]> {
  const result: Record<string, string[]> = {}
  const rawData =
    error instanceof AxiosError
      ? error.response?.data
      : error instanceof ApiError
        ? { error: { details: error.details } }
        : undefined
  const body = readErrorBody(rawData)
  const issues = extractStructuredIssues(body?.rawDetails)
  const labels = extraFieldLabels
    ? { ...FIELD_LABELS, ...extraFieldLabels }
    : FIELD_LABELS
  for (const issue of issues) {
    const key = issue.path.join('.') || '_form'
    const text = localizeStructuredIssue(issue)
    const label = key === '_form' ? '' : translateFieldName(key, labels)
    const list = result[key] ?? []
    list.push(label ? `${label}：${text}` : text)
    result[key] = list
  }
  return result
}

export function createApiErrorHelpers(
  extraCodeMessages?: Readonly<Record<string, string>>,
  extraFieldLabels?: Readonly<Record<string, string>>
) {
  const codeMessages: Readonly<Record<string, string>> = extraCodeMessages
    ? { ...BASE_CODE_MESSAGES, ...extraCodeMessages }
    : BASE_CODE_MESSAGES
  const fieldLabels: Readonly<Record<string, string>> = extraFieldLabels
    ? { ...FIELD_LABELS, ...extraFieldLabels }
    : FIELD_LABELS

  function describeError(error: unknown): ApiErrorInfo {
    if (error instanceof ApiError) {
      return {
        status: error.status,
        code: error.code,
        message: error.message,
        outcomeUnknown: error.outcomeUnknown,
        ...(error.details !== undefined ? { details: error.details } : {}),
      }
    }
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
      const detailText = formatValidationDetails(body?.rawDetails, fieldLabels)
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
    } else if (code === 'supplier_price_required_by_cost_plus') {
      const ids = body?.details?.dependent_customer_version_ids
      if (Array.isArray(ids) && ids.length > 0) {
        message = `${codeMessages.supplier_price_required_by_cost_plus}（关联 ${ids.length} 条客户公式价卡）`
      }
    } else if (code === 'price_version_referenced_by_active_rule') {
      const modCount = Array.isArray(body?.details?.modifier_ids)
        ? body.details.modifier_ids.length
        : 0
      const ovCount = Array.isArray(body?.details?.override_ids)
        ? body.details.override_ids.length
        : 0
      const refParts: string[] = []
      if (modCount > 0) refParts.push(`${modCount} 条调价规则`)
      if (ovCount > 0) refParts.push(`${ovCount} 条专属覆盖`)
      if (refParts.length > 0) {
        message = `${codeMessages.price_version_referenced_by_active_rule}（当前引用：${refParts.join('、')}）`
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

  return {
    codeMessages,
    describeError,
    parseApiError: describeError,
    formatApiError: (error: unknown) => describeError(error).message,
    isApiError,
    getFieldErrors: (error: unknown) => getFieldErrors(error, extraFieldLabels),
  }
}

const defaultHelpers = createApiErrorHelpers()

export const describeError = defaultHelpers.describeError
export const parseApiError = defaultHelpers.parseApiError
export const formatApiError = defaultHelpers.formatApiError
