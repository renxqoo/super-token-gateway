const LOCAL_GATEWAY_ORIGIN = 'http://127.0.0.1:8080'

type LocationLike = {
  origin: string
  protocol: string
  hostname: string
  port: string
}

function normalizeHttpOrigin(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null
    }
    const suffix = parsed.pathname === '/' ? '' : parsed.pathname
    return `${parsed.origin}${suffix}`.replace(/\/+$/, '')
  } catch {
    return null
  }
}

export function resolveGatewayPublicOrigin(
  configuredOrigin?: string,
  loc?: LocationLike
): string {
  if (configuredOrigin) {
    const normalized = normalizeHttpOrigin(configuredOrigin)
    if (normalized) return normalized
  }
  const current =
    loc ?? (typeof window !== 'undefined' ? window.location : undefined)
  if (!current) return LOCAL_GATEWAY_ORIGIN
  const host = current.hostname.toLowerCase()
  if (host === 'localhost' || host === '127.0.0.1') {
    return LOCAL_GATEWAY_ORIGIN
  }
  const portSuffix = current.port ? `:${current.port}` : ''
  if (host.startsWith('app.')) {
    return `${current.protocol}//api.${host.slice(4)}${portSuffix}`
  }
  if (host.startsWith('admin.')) {
    return `${current.protocol}//api.${host.slice(6)}${portSuffix}`
  }
  return current.origin.replace(/\/+$/, '')
}
