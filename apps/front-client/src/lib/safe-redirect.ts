import { hasControlChar } from './safe-url'

export function safeRedirect(target: string | undefined, fallback = '/') {
  if (
    !target ||
    !target.startsWith('/') ||
    target.startsWith('//') ||
    target.includes('\\') ||
    hasControlChar(target)
  ) {
    return fallback
  }
  try {
    const base = 'http://internal.invalid'
    const url = new URL(target, base)
    if (url.origin !== base || url.pathname.startsWith('//')) return fallback
    if (
      url.pathname === '/sign-in' ||
      url.pathname.startsWith('/sign-in/') ||
      url.pathname === '/login' ||
      url.pathname.startsWith('/login/') ||
      url.pathname === '/register' ||
      url.pathname.startsWith('/register/') ||
      url.pathname === '/verify-email' ||
      url.pathname.startsWith('/verify-email/') ||
      url.pathname === '/reset-password' ||
      url.pathname.startsWith('/reset-password/')
    ) {
      return fallback
    }
    return `${url.pathname}${url.search}${url.hash}`
  } catch {
    return fallback
  }
}
