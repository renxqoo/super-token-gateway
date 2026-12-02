import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { type WriteResult } from '@/api/http'
import { handleServerError } from '@/lib/handle-server-error'

type ApiMutationOptions<TInput, TData> = {
  mutationFn: (input: TInput) => Promise<WriteResult<TData>>
  successText: string
  pendingText?: string
  refresh?: string[]
  inlineError?: boolean
  onDone?: (result: WriteResult<TData>) => void
}

export function useApiMutation<TInput, TData>({
  mutationFn,
  successText,
  pendingText = '请求已受理，后台正在处理',
  refresh = [],
  inlineError = false,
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
      if (!inlineError) handleServerError(error)
    },
    onSettled: () => {
      for (const key of refresh)
        void queryClient.invalidateQueries({ queryKey: [key] })
    },
  })
}
