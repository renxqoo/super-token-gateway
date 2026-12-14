import { type RequestDiagnosticSummary } from '@/api/finance'

export function clientLabel(client: string | null) {
  if (!client) return '未提供'
  return client === 'Other' ? '未识别' : client
}

export function gatewayHttpDetails(
  diagnostics?: RequestDiagnosticSummary | null
) {
  const http = diagnostics?.gateway_http
  if (!http) return []
  return [
    { label: 'HTTP 方法', value: http.method },
    { label: '请求路径（脱敏）', value: http.path },
    { label: '客户端类型', value: clientLabel(http.client) },
  ]
}
