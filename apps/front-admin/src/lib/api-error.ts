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
  invalid_current_password: '当前密码不正确',
  current_password_required: '修改密码时必须填写当前密码',
  empty_profile_update: '请填写名称或新密码后再保存',
  account_disabled: '账号已停用',
  forbidden: '需要超级管理员权限',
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
  model_not_found: '模型不存在或已删除',
  route_not_found: '模型路由不存在或已删除',
  order_not_found: '支付订单不存在',
  plan_not_found: '订阅套餐不存在',
  user_not_found: '用户不存在',
  email_already_exists:
    '该邮箱已被注册，请切换为「绑定已有用户」或使用其他邮箱',
  personal_org_already_exists:
    '该登录账号已拥有个人客户账户，如需新增独立结算账户请选择「组织客户」',
  external_customer_cannot_be_promoted:
    '外部客户账号不可直接提升为平台管理员，请在「平台管理员」页签新建专用管理员账号',
  application_already_processed: '该组织开通申请已处理完成，不可重复操作',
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
  email_verification_required: '请先完成邮箱验证后再继续操作',
  api_key_disabled_by_platform_admin:
    '该 API Key 已被平台管理员停用，无法自行重新启用',
  email_already_registered: '该邮箱已被注册',
  invalid_reset_token: '密码重置链接无效或已被使用',
  reset_token_expired: '密码重置链接已过期，请重新发起重置',
  invalid_verify_token: '邮箱验证链接无效或已被使用',
  verify_token_expired: '邮箱验证链接已过期，请重新发送验证邮件',
  email_already_verified: '该邮箱已完成验证，无需重复操作',
  already_member: '该用户已是当前组织成员',
  invitation_already_pending: '该邮箱已存在待处理的组织邀请',
  cannot_unlink_last_login_method:
    '无法解绑最后一个登录方式，请先设置密码或绑定其他登录方式',
  member_key_creation_disabled: '当前组织已禁止普通成员自行创建 API Key',
  member_suspended: '该成员在当前组织的访问权限已被暂停',
  cannot_suspend_self: '不能暂停自己的组织成员权限',
  slug_already_taken: '该唯一标识（Slug）已被占用，请更换后重试',
  self_referral_forbidden: '不能使用自己组织的推荐码',
  subscription_not_active: '该订阅当前未处于生效状态',
  subscription_not_found: '未找到对应的订阅记录',
  async_task_not_cancellable: '当前异步任务状态不支持取消',
  cannot_demote_sole_owner: '组织必须保留至少一名所有者，无法降级唯一所有者',
  cannot_remove_sole_owner: '组织必须保留至少一名所有者，无法移除唯一所有者',
  invoice_already_void: '该发票已作废，不可重复操作',
  invoice_not_found: '未找到对应的发票记录',
  mail_already_sent: '该邮件已投递成功，无需重试',
  mail_job_not_found: '未找到对应的邮件投递记录',
  redeem_code_already_expired: '该兑换码已过期',
  max_uses_below_used_count: '最大使用次数不能小于已领取次数',
  user_disabled: '该用户账号已被停用',
  ip_allowlist_empty: '请先至少添加一条合法 IP/CIDR，再开启控制台白名单拦截',
  transaction_not_found: '未找到对应的账本流水记录',
  override_not_found: '未找到对应的限流或定价覆盖记录',
  application_not_found: '未找到对应的组织开通申请',
  invitation_already_accepted: '该组织邀请已被接受',
  invitation_not_found: '组织邀请不存在或已失效',
  member_not_found: '指定成员不属于当前组织',
  personal_org_single_owner: '个人工作空间仅支持单一所有者',
  redeem_code_not_found: '未找到对应的兑换码',
  upstream_model_required: '执行最小对话探活前请先指定上游模型 ID',
}

const GENERIC_VALIDATION_MESSAGES = new Set([
  'validation failed',
  'validation_error',
  'invalid input',
  'invalid request',
  'bad request',
])

const FIELD_LABELS: Record<string, string> = {
  from: '开始日期',
  to: '结束日期',
  email: '邮箱',
  admin_email: '管理员邮箱',
  owner_email: '归属邮箱',
  password: '密码',
  admin_password: '管理员密码',
  owner_password: '初始密码',
  current_password: '当前密码',
  new_password: '新密码',
  name: '名称',
  display_name: '显示名称',
  slug: '唯一标识（Slug）',
  code: '代码',
  public_id: '模型 ID',
  upstream_model_id: '上游模型 ID',
  base_url: '上游地址（Base URL）',
  api_key: 'API 密钥',
  settlement_currency: '结算币种',
  currency: '币种',
  max_concurrency: '最大并发数',
  min_balance_atoms: '最低余额阈值',
  cash_delta_atoms: '现金变动额',
  amount_atoms: '金额',
  expires_at: '到期时间',
  webhook_url: 'Webhook 地址',
  allowed_ip_cidrs: 'IP 白名单',
  rpm_limit: 'RPM 限流',
  tpm_limit: 'TPM 限流',
  spend_limit_window: '消费限额周期',
  spend_limit_atoms: '消费限额',
  reason: '原因',
}

function translateFieldName(rawPath: string): string {
  const trimmed = rawPath.trim()
  if (!trimmed) return ''
  const segments = trimmed.split('.').filter(Boolean)
  const leaf = segments[segments.length - 1] ?? trimmed
  return FIELD_LABELS[trimmed] ?? FIELD_LABELS[leaf] ?? trimmed
}

function localizeValidationMessage(raw: string): string {
  const text = raw.trim()
  if (!text) return ''
  if (/[\u4e00-\u9fff]/.test(text)) return text
  const lower = text.toLowerCase()
  if (lower.includes('to date must be on or after from date')) {
    return '结束日期不能早于开始日期'
  }
  if (lower.includes('invalid email')) {
    return '邮箱格式不正确'
  }
  if (lower.includes('invalid uuid')) {
    return '标识格式不正确'
  }
  if (
    lower.includes('invalid iso date') ||
    lower.includes('invalid datetime')
  ) {
    return '日期或时间格式不正确'
  }
  if (lower.includes('invalid url')) {
    return '链接地址格式不正确'
  }
  if (
    /must match pattern\s*\/.*\//i.test(text) ||
    lower.includes('invalid format') ||
    lower.includes('invalid string')
  ) {
    return '格式不符合要求'
  }
  const minStrMatch = /expected string to have >=(\d+)/i.exec(text)
  if (minStrMatch) {
    return `长度不能少于 ${minStrMatch[1]} 个字符`
  }
  const maxStrMatch = /expected string to have <=(\d+)/i.exec(text)
  if (maxStrMatch) {
    return `长度不能超过 ${maxStrMatch[1]} 个字符`
  }
  const minNumMatch = /(?:expected number to be|must be)\s*>=\s*(\d+)/i.exec(
    text
  )
  if (minNumMatch) {
    return `数值不能小于 ${minNumMatch[1]}`
  }
  const maxNumMatch = /(?:expected number to be|must be)\s*<=\s*(\d+)/i.exec(
    text
  )
  if (maxNumMatch) {
    return `数值不能大于 ${maxNumMatch[1]}`
  }
  if (lower.includes('invalid option') || lower.includes('invalid enum')) {
    return '选项不在允许范围内'
  }
  if (
    lower.includes('required') ||
    lower.includes('expected string, received undefined')
  ) {
    return '不能为空'
  }
  if (lower.includes('expected number') || lower.includes('expected int')) {
    return '请填写有效数字'
  }
  if (lower.includes('unrecognized key')) {
    return '包含不支持的参数字段'
  }
  return '格式或取值无效'
}

function formatIssueList(items: unknown[]): string[] {
  const parts: string[] = []
  for (const item of items) {
    if (typeof item === 'string' && item.trim()) {
      parts.push(localizeValidationMessage(item))
      continue
    }
    if (typeof item !== 'object' || item === null) continue
    const rec = item as {
      path?: unknown
      field?: unknown
      message?: unknown
    }
    const rawPath = Array.isArray(rec.path)
      ? rec.path
          .filter((seg) => typeof seg === 'string' || typeof seg === 'number')
          .join('.')
      : typeof rec.path === 'string'
        ? rec.path.trim()
        : typeof rec.field === 'string'
          ? rec.field.trim()
          : ''
    const pathText = translateFieldName(rawPath)
    const msgText =
      typeof rec.message === 'string'
        ? localizeValidationMessage(rec.message)
        : ''
    if (pathText && msgText) {
      parts.push(`${pathText}：${msgText}`)
    } else if (msgText) {
      parts.push(msgText)
    } else if (pathText) {
      parts.push(`${pathText}格式无效`)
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
        const fieldLabel = translateFieldName(field)
        if (Array.isArray(value)) {
          const text = value
            .filter((item): item is string => typeof item === 'string')
            .map((item) => localizeValidationMessage(item))
            .filter(Boolean)
            .join('、')
          if (text) parts.push(`${fieldLabel}：${text}`)
        } else if (typeof value === 'string' && value.trim()) {
          parts.push(`${fieldLabel}：${localizeValidationMessage(value)}`)
        }
      }
    } else {
      for (const [field, value] of Object.entries(rec)) {
        const fieldLabel = translateFieldName(field)
        if (typeof value === 'string' && value.trim()) {
          parts.push(`${fieldLabel}：${localizeValidationMessage(value)}`)
        } else if (Array.isArray(value)) {
          const nested = formatIssueList(value).join('、')
          if (nested) parts.push(`${fieldLabel}：${nested}`)
        } else if (typeof value === 'number' || typeof value === 'boolean') {
          parts.push(`${fieldLabel}：${String(value)}`)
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
    const colonIdx = trimmedMessage.indexOf(': ')
    if (
      colonIdx > 0 &&
      !/[\u4e00-\u9fff]/.test(trimmedMessage.slice(0, colonIdx))
    ) {
      const fieldLabel = translateFieldName(trimmedMessage.slice(0, colonIdx))
      const localizedMsg = localizeValidationMessage(
        trimmedMessage.slice(colonIdx + 2)
      )
      return fieldLabel ? `${fieldLabel}：${localizedMsg}` : localizedMsg
    }
    return localizeValidationMessage(trimmedMessage)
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
