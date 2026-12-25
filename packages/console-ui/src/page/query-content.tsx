import { type ReactNode } from 'react'
import { type UseQueryResult } from '@tanstack/react-query'
import { ErrorAlert } from '../display/error-alert'
import { type ApiErrorInfo } from '../lib/api-error'
import { TableSkeleton } from './table-skeleton'

export type QueryContentProps<T> = {
  query: UseQueryResult<T>
  fallback?: ReactNode
  parseError?: (error: unknown) => ApiErrorInfo
  children: (data: T) => ReactNode
}

export function QueryContent<T>({
  query,
  fallback,
  parseError,
  children,
}: QueryContentProps<T>) {
  if (query.data !== undefined) {
    return (
      <>
        {query.isError && (
          <ErrorAlert
            error={query.error}
            parseError={parseError}
            onRetry={() => void query.refetch()}
          />
        )}
        {children(query.data)}
      </>
    )
  }
  if (query.isError) {
    return (
      <ErrorAlert
        error={query.error}
        parseError={parseError}
        onRetry={() => void query.refetch()}
      />
    )
  }
  return fallback ?? <TableSkeleton />
}
