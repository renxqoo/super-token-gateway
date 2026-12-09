import { useState } from 'react'

export function usePager(initialPageSize = 20) {
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(initialPageSize)

  return {
    page,
    pageSize,
    offset: (page - 1) * pageSize,
    reset: () => setPage(1),
    pagerProps: (total: number) => ({
      page,
      pageSize,
      hasNext: page * pageSize < total,
      total,
      onChange: (patch: { page?: number; pageSize?: number }) => {
        if (patch.pageSize !== undefined) {
          setPageSize(patch.pageSize)
          setPage(1)
          return
        }
        setPage(patch.page ?? 1)
      },
    }),
  }
}
