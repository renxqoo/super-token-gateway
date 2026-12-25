import { type ReactNode } from 'react'
import { ConfirmDialog } from '../chrome/confirm-dialog'
import { ErrorAlert } from '../display/error-alert'
import { useApiMutation } from '../hooks/use-api-mutation'
import { type ApiErrorInfo } from '../lib/api-error'
import { type WriteResult } from '../lib/http'

export type ConfirmActionProps = {
  title: string
  description: string
  confirmText: string
  successText: string
  pendingText?: string
  destructive?: boolean
  refresh?: string[]
  parseError?: (error: unknown) => ApiErrorInfo
  children?: ReactNode
  onClose: () => void
  onConfirm: () => Promise<WriteResult<unknown>>
}

export function ConfirmAction({
  title,
  description,
  confirmText,
  successText,
  pendingText,
  destructive,
  refresh,
  parseError,
  children,
  onClose,
  onConfirm,
}: ConfirmActionProps) {
  const mutation = useApiMutation({
    mutationFn: () => onConfirm(),
    successText,
    pendingText,
    refresh,
    inlineError: true,
    parseError,
    onDone: onClose,
  })
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => !open && !mutation.isPending && onClose()}
      title={title}
      desc={description}
      cancelBtnText='取消'
      confirmText={confirmText}
      destructive={destructive}
      isLoading={mutation.isPending}
      handleConfirm={() => mutation.mutate(undefined)}
    >
      {children}
      {mutation.isError && (
        <ErrorAlert error={mutation.error} write parseError={parseError} />
      )}
    </ConfirmDialog>
  )
}
