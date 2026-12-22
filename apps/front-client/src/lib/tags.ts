export function parseTagList(raw: string): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const part of raw.split(/[,，\n]+/)) {
    const trimmed = part.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    result.push(trimmed)
  }
  return result
}

export function formatTagList(
  tags: readonly string[] | null | undefined
): string {
  return (tags ?? []).join(', ')
}
