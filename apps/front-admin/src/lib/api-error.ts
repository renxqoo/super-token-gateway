import {
  ApiError,
  createApiErrorHelpers,
  type ApiErrorInfo,
} from '@gateway/console-ui/lib/api-error'

export { ApiError, type ApiErrorInfo }

const codeMessages: Record<string, string> = {
  forbidden: '需要超级管理员权限',
  immutable_field: '结算币种已锁定，不可修改',
  currency_locked: '该组织已产生账务流水，结算币种已锁定，不可切换',
  organization_not_found: '组织不存在',
  gateway_unreachable: '无法连接到上游推理网关',
  ssrf_blocked: '上游地址被 SSRF 安全策略拦截（禁止访问内网或环回地址）',
}

export const {
  describeError,
  parseApiError,
  formatApiError,
  isApiError,
  getFieldErrors,
} = createApiErrorHelpers(codeMessages)
