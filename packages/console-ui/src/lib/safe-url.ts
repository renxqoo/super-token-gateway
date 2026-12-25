const WECHAT_PAY_URI_RE = /^weixin:\/\/wxpay\//i

export function hasControlChar(raw: string): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

export function safeExternalHttpUrl(
  raw: string | null | undefined
): string | null {
  if (typeof raw !== 'string' || hasControlChar(raw)) return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null
    }
    return parsed.href
  } catch {
    return null
  }
}

export function isWechatPayUri(raw: string | null | undefined): boolean {
  if (typeof raw !== 'string' || hasControlChar(raw)) return false
  const trimmed = raw.trim()
  if (!trimmed) return false
  return WECHAT_PAY_URI_RE.test(trimmed)
}
