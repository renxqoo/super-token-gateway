import {
  createApiErrorHelpers,
  type ApiErrorInfo,
} from '@gateway/console-ui/lib/api-error'

export type { ApiErrorInfo }

const codeMessages: Record<string, string> = {
  forbidden: '当前组织权限不足',
  ssrf_blocked:
    'Webhook 地址被安全策略拦截（仅允许公开 HTTPS 地址，禁止内网或环回地址）',
  api_key_disabled_by_platform_admin:
    '该 API Key 已被平台管理员停用，无法自行重新启用，请联系平台客服',
  member_key_creation_disabled:
    '当前组织已禁止普通成员自行创建 API Key，请联系组织管理员',
  member_suspended: '您在当前组织的访问权限已被暂停，请联系组织管理员',
}

const helpers = createApiErrorHelpers(codeMessages)

export const describeError = helpers.describeError
export const parseApiError = helpers.parseApiError
export const formatApiError = helpers.formatApiError
export const getFieldErrors = helpers.getFieldErrors
export const isApiError = helpers.isApiError
