import { type ReactNode } from 'react'
import { type UseQueryResult } from '@tanstack/react-query'
import { ErrorAlert } from '@/components/display/error-alert'
import { TableSkeleton } from './table-skeleton'

type QueryContentProps<T> = {
  query: UseQueryResult<T>
  fallback?: ReactNode
  children: (data: T) => ReactNode
}

export function QueryContent<T>({
  query,
  fallback,
  children,
}: QueryContentProps<T>) {
  if (query.data !== undefined) {
    return (
      <>
        {query.isError && (
          <ErrorAlert
            error={query.error}
            onRetry={() => void query.refetch()}
          />
        )}
        {children(query.data)}
      </>
    )
  }
  if (query.isError) {
    return (
      <ErrorAlert error={query.error} onRetry={() => void query.refetch()} />
    )
  }
  return fallback ?? <TableSkeleton />
}
