function decodeSearchValue(key: string, value: string): string | number {
  const paging = key === 'page' || key === 'pageSize'
  if (paging || value.startsWith('"')) {
    try {
      const decoded: unknown = JSON.parse(value)
      if (typeof decoded === 'string') return decoded
      if (
        paging &&
        typeof decoded === 'number' &&
        Number.isSafeInteger(decoded)
      )
        return decoded
    } catch {
      return value
    }
  }
  return value
}

export function parseAdminSearch(search: string) {
  const params = Object.create(null) as Record<string, string | number>
  const seen = new Set<string>()
  for (const [key, raw] of new URLSearchParams(search)) {
    if (seen.has(key)) delete params[key]
    else {
      seen.add(key)
      params[key] = decodeSearchValue(key, raw)
    }
  }
  return params
}
