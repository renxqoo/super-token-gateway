export type ValidationIssue = {
  readonly path: readonly string[]
  readonly code?: string
  readonly origin?: string
  readonly format?: string
  readonly minimum?: number | string
  readonly maximum?: number | string
  readonly inclusive?: boolean
  readonly expected?: string
  readonly values?: readonly unknown[]
  readonly keys?: readonly string[]
  readonly exact?: boolean
}

export const FIELD_LABELS: Readonly<Record<string, string>> = {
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

export function translateFieldName(
  rawPath: string,
  labels: Readonly<Record<string, string>>
): string {
  const trimmed = rawPath.trim()
  if (!trimmed) return ''
  const segments = trimmed.split('.').filter(Boolean)
  const leaf = segments[segments.length - 1] ?? trimmed
  return labels[trimmed] ?? labels[leaf] ?? trimmed
}

export function localizeStructuredIssue(issue: ValidationIssue): string {
  switch (issue.code) {
    case 'invalid_format': {
      switch (issue.format) {
        case 'email':
          return '邮箱格式不正确'
        case 'uuid':
          return '标识格式不正确'
        case 'url':
          return '链接地址格式不正确'
        case 'datetime':
        case 'date':
        case 'time':
          return '日期或时间格式不正确'
        case 'ipv4':
        case 'ipv6':
        case 'cidrv4':
        case 'cidrv6':
          return 'IP 或 CIDR 格式不正确'
        default:
          return '格式不符合要求'
      }
    }
    case 'too_small': {
      const min = issue.minimum
      if (issue.origin === 'string') {
        if (min === 1 && issue.inclusive !== false) return '不能为空'
        if (min !== undefined) {
          if (issue.exact) return `长度必须为 ${min} 个字符`
          return issue.inclusive === false
            ? `长度必须大于 ${min} 个字符`
            : `长度不能少于 ${min} 个字符`
        }
        return '内容长度不足'
      }
      if (issue.origin === 'array' || issue.origin === 'set') {
        if (min === 1 && issue.inclusive !== false) return '至少需要 1 项'
        if (min !== undefined) {
          return issue.exact ? `必须包含 ${min} 项` : `不能少于 ${min} 项`
        }
        return '列表项数不足'
      }
      if (min !== undefined) {
        return issue.inclusive === false
          ? `数值必须大于 ${min}`
          : `数值不能小于 ${min}`
      }
      return '数值过小'
    }
    case 'too_big': {
      const max = issue.maximum
      if (issue.origin === 'string') {
        if (max !== undefined) {
          if (issue.exact) return `长度必须为 ${max} 个字符`
          return issue.inclusive === false
            ? `长度必须小于 ${max} 个字符`
            : `长度不能超过 ${max} 个字符`
        }
        return '内容长度超出上限'
      }
      if (issue.origin === 'array' || issue.origin === 'set') {
        if (max !== undefined) {
          return issue.exact ? `必须包含 ${max} 项` : `不能超过 ${max} 项`
        }
        return '列表项数超出上限'
      }
      if (max !== undefined) {
        return issue.inclusive === false
          ? `数值必须小于 ${max}`
          : `数值不能大于 ${max}`
      }
      return '数值过大'
    }
    case 'invalid_value':
      return '选项不在允许范围内'
    case 'invalid_type': {
      if (
        issue.expected === 'number' ||
        issue.expected === 'int' ||
        issue.expected === 'bigint'
      ) {
        return '请填写有效数字'
      }
      if (issue.expected === 'boolean') return '请填写有效的布尔值'
      if (issue.expected === 'array') return '请提供有效的列表'
      if (issue.expected === 'object' || issue.expected === 'record') {
        return '请提供有效的对象'
      }
      return '参数类型不正确或缺失'
    }
    case 'unrecognized_keys':
      return issue.keys && issue.keys.length > 0
        ? `包含不支持的参数字段（${issue.keys.join('、')}）`
        : '包含不支持的参数字段'
    case 'not_multiple_of':
      return '数值不符合步进要求'
    case 'invalid_union':
      return '参数取值不符合允许格式'
    case 'custom':
      return '参数取值不符合业务校验规则'
    default:
      return '格式或取值无效'
  }
}

function parseValidationIssue(raw: unknown): ValidationIssue | null {
  if (typeof raw !== 'object' || raw === null) return null
  const rec = raw as Record<string, unknown>
  const path = Array.isArray(rec.path)
    ? rec.path
        .filter((seg) => typeof seg === 'string' || typeof seg === 'number')
        .map(String)
    : typeof rec.path === 'string' && rec.path.trim()
      ? [rec.path.trim()]
      : typeof rec.field === 'string' && rec.field.trim()
        ? [rec.field.trim()]
        : []
  return {
    path,
    ...(typeof rec.code === 'string' ? { code: rec.code } : {}),
    ...(typeof rec.origin === 'string' ? { origin: rec.origin } : {}),
    ...(typeof rec.format === 'string' ? { format: rec.format } : {}),
    ...(typeof rec.minimum === 'number' || typeof rec.minimum === 'string'
      ? { minimum: rec.minimum }
      : {}),
    ...(typeof rec.maximum === 'number' || typeof rec.maximum === 'string'
      ? { maximum: rec.maximum }
      : {}),
    ...(typeof rec.inclusive === 'boolean' ? { inclusive: rec.inclusive } : {}),
    ...(typeof rec.expected === 'string' ? { expected: rec.expected } : {}),
    ...(Array.isArray(rec.values) ? { values: rec.values } : {}),
    ...(Array.isArray(rec.keys)
      ? { keys: rec.keys.filter((k): k is string => typeof k === 'string') }
      : {}),
    ...(typeof rec.exact === 'boolean' ? { exact: rec.exact } : {}),
  }
}

export function extractStructuredIssues(
  rawDetails: unknown
): ValidationIssue[] {
  const candidates = Array.isArray(rawDetails)
    ? rawDetails
    : typeof rawDetails === 'object' &&
        rawDetails !== null &&
        Array.isArray((rawDetails as Record<string, unknown>).issues)
      ? ((rawDetails as Record<string, unknown>).issues as unknown[])
      : typeof rawDetails === 'object' &&
          rawDetails !== null &&
          Array.isArray((rawDetails as Record<string, unknown>).errors)
        ? ((rawDetails as Record<string, unknown>).errors as unknown[])
        : []
  const result: ValidationIssue[] = []
  for (const item of candidates) {
    const parsed = parseValidationIssue(item)
    if (parsed) result.push(parsed)
  }
  return result
}

export function formatValidationDetails(
  rawDetails: unknown,
  labels: Readonly<Record<string, string>>
): string | null {
  const issues = extractStructuredIssues(rawDetails)
  const parts: string[] = []
  for (const issue of issues) {
    const pathText = translateFieldName(issue.path.join('.'), labels)
    const localized = localizeStructuredIssue(issue)
    parts.push(pathText ? `${pathText}：${localized}` : localized)
  }
  if (parts.length > 0) {
    return parts.slice(0, 5).join('；')
  }
  if (
    typeof rawDetails === 'object' &&
    rawDetails !== null &&
    !Array.isArray(rawDetails)
  ) {
    const rec = rawDetails as Record<string, unknown>
    if (
      typeof rec.fieldErrors === 'object' &&
      rec.fieldErrors !== null &&
      !Array.isArray(rec.fieldErrors)
    ) {
      for (const field of Object.keys(
        rec.fieldErrors as Record<string, unknown>
      )) {
        const label = translateFieldName(field, labels)
        if (label) parts.push(`${label}：格式或取值无效`)
      }
    }
  }
  return parts.length > 0 ? parts.slice(0, 5).join('；') : null
}
