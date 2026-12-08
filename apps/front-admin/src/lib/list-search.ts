import { z } from 'zod'

export const pageSizes = [20, 50, 100] as const
export const defaultPageSize = pageSizes[0]

export const textFilter = z
  .union([
    z.string(),
    z.number().transform(String),
    z.boolean().transform(String),
  ])
  .pipe(z.string().min(1))
  .optional()
  .catch(undefined)

const pagingShape = {
  page: z.number().int().min(1).optional().catch(undefined),
  pageSize: z.literal(pageSizes).optional().catch(undefined),
}

export function listSearch<Key extends string>(...keys: Key[]) {
  const filters = Object.fromEntries(
    keys.map((key) => [key, textFilter])
  ) as Record<Key, typeof textFilter>
  return z.object({ ...pagingShape, ...filters })
}

export type ListSearch = {
  page?: number
  pageSize?: (typeof pageSizes)[number]
}

export type SearchPatch = Record<string, string | number | undefined>
