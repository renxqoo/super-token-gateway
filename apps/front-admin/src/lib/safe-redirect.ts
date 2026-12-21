function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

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
      url.pathname === '/quickstart' ||
      url.pathname.startsWith('/quickstart/')
    ) {
      return fallback
    }
    return `${url.pathname}${url.search}${url.hash}`
  } catch {
    return fallback
  }
}
