export function safeRedirect(target: string | undefined, fallback = '/') {
  if (!target || !target.startsWith('/') || target.startsWith('//')) {
    return fallback
  }
  if (target.includes('\\')) return fallback
  try {
    const base = 'http://internal.invalid'
    const url = new URL(target, base)
    if (url.origin !== base || url.pathname.startsWith('//')) return fallback
    if (
      url.pathname === '/sign-in' ||
      url.pathname === '/login' ||
      url.pathname === '/register'
    ) {
      return fallback
    }
    return `${url.pathname}${url.search}${url.hash}`
  } catch {
    return fallback
  }
}
