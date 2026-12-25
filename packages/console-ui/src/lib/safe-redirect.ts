import { hasControlChar } from './safe-url'

export const DEFAULT_BLOCKED_REDIRECT_PATHS = [
  '/sign-in',
  '/login',
  '/register',
  '/verify-email',
  '/reset-password',
  '/quickstart',
] as const

export type SanitizeRedirectOptions = {
  fallback?: string
  blockedPaths?: readonly string[]
}

export function sanitizeRedirectTarget(
  raw: string | undefined,
  options?: SanitizeRedirectOptions
): string {
  const fallback = options?.fallback ?? '/'
  const blockedPaths = options?.blockedPaths ?? DEFAULT_BLOCKED_REDIRECT_PATHS
  if (
    !raw ||
    !raw.startsWith('/') ||
    raw.startsWith('//') ||
    raw.includes('\\') ||
    hasControlChar(raw)
  ) {
    return fallback
  }
  try {
    const base = 'http://internal.invalid'
    const url = new URL(raw, base)
    if (url.origin !== base || url.pathname.startsWith('//')) return fallback
    for (const blocked of blockedPaths) {
      if (url.pathname === blocked || url.pathname.startsWith(`${blocked}/`)) {
        return fallback
      }
    }
    return `${url.pathname}${url.search}${url.hash}`
  } catch {
    return fallback
  }
}

export function safeRedirect(
  target: string | undefined,
  fallback = '/',
  blockedPaths?: readonly string[]
): string {
  return sanitizeRedirectTarget(target, { fallback, blockedPaths })
}
