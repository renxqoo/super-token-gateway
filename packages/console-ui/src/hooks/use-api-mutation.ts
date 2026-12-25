import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { type ApiErrorInfo } from '../lib/api-error'
import { handleServerError } from '../lib/handle-server-error'
import { type WriteResult } from '../lib/http'

export type ApiMutationOptions<TInput, TData> = {
  mutationFn: (input: TInput) => Promise<WriteResult<TData>>
  successText: string
  pendingText?: string
  refresh?: string[]
  inlineError?: boolean
  parseError?: (error: unknown) => ApiErrorInfo
  onDone?: (result: WriteResult<TData>) => void
}

export function useApiMutation<TInput, TData>({
  mutationFn,
  successText,
  pendingText = '请求已受理，后台正在处理',
  refresh = [],
  inlineError = false,
  parseError,
  onDone,
}: ApiMutationOptions<TInput, TData>) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn,
    onSuccess: (result) => {
      if (result.pending) toast.info(pendingText)
      else toast.success(successText)
      onDone?.(result)
    },
    onError: (error) => {
      if (!inlineError) handleServerError(error, parseError)
    },
    onSettled: () => {
      for (const key of refresh) {
        void queryClient.invalidateQueries({ queryKey: [key] })
      }
    },
  })
}
