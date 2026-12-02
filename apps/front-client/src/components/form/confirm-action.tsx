import { type ReactNode } from 'react'
import { type WriteResult } from '@/api/http'
import { useApiMutation } from '@/hooks/use-api-mutation'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { ErrorAlert } from '@/components/display/error-alert'

type ConfirmActionProps = {
  title: string
  description: string
  confirmText: string
  successText: string
  pendingText?: string
  destructive?: boolean
  refresh?: string[]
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
      {mutation.isError && <ErrorAlert error={mutation.error} write />}
    </ConfirmDialog>
  )
}
