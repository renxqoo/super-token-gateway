export type PageQuery = { limit: number; offset: number }

export type OffsetPage<T> = {
  items: T[]
  total?: number
  catalogStale?: boolean
}

export function toPageQuery(page: number, pageSize: number): PageQuery {
  return { limit: pageSize + 1, offset: (page - 1) * pageSize }
}

export function toPageView<T>(
  result: OffsetPage<T>,
  page: number,
  pageSize: number
) {
  return {
    rows: result.items.slice(0, pageSize),
    hasNext:
      result.total === undefined
        ? result.items.length > pageSize
        : page * pageSize < result.total,
    total: result.total,
  }
}

const batchSize = 200

export async function fetchAll<T>(
  fetchPage: (query: PageQuery) => Promise<OffsetPage<T>>,
  maxItems = 1000
) {
  const items: T[] = []
  while (items.length < maxItems) {
    const page = await fetchPage({ limit: batchSize, offset: items.length })
    items.push(...page.items)
    if (page.items.length < batchSize) break
  }
  return items
}
