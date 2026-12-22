export function resolveGatewayCurlOrigin(loc?: {
  origin: string
  port: string
}): string {
  const configured = import.meta.env.VITE_GATEWAY_ORIGIN?.trim()
  if (configured) return configured.replace(/\/+$/, '')
  const current =
    loc ?? (typeof window !== 'undefined' ? window.location : undefined)
  if (!current) return 'http://127.0.0.1:8080'
  if (
    current.port === '5173' ||
    current.port === '5174' ||
    current.port === '8093'
  ) {
    return 'http://127.0.0.1:8080'
  }
  return current.origin
}
