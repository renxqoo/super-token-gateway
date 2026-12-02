export type PageQuery = { limit: number; offset: number }

export type OffsetPage<T> = { items: T[]; total?: number }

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
