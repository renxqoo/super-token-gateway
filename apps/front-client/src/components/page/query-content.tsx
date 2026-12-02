import { type ReactNode } from 'react'
import { type UseQueryResult } from '@tanstack/react-query'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorAlert } from '@/components/display/error-alert'

type QueryContentProps<T> = {
  query: UseQueryResult<T>
  children: (data: T) => ReactNode
}

export function QueryContent<T>({ query, children }: QueryContentProps<T>) {
  if (query.data !== undefined)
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
  if (query.isError)
    return (
      <ErrorAlert error={query.error} onRetry={() => void query.refetch()} />
    )
  return (
    <div className='space-y-2' role='status' aria-label='加载中'>
      <Skeleton className='h-8 w-1/2' />
      <Skeleton className='h-24 w-full' />
    </div>
  )
}
