import { type ReactNode, useState } from 'react'
import { type FieldValues } from 'react-hook-form'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { ApiForm, type ApiFormProps } from './api-form'

type FormDialogProps<In extends FieldValues, Out, Data> = Omit<
  ApiFormProps<In, Out, Data>,
  'onPendingChange' | 'secondaryAction' | 'className' | 'resetOnDone'
> & {
  onClose: () => void
  title: string
  description: ReactNode
  wide?: boolean
  closeOnSuccess?: boolean
  cancelText?: string
}

export function FormDialog<In extends FieldValues, Out, Data>({
  onClose,
  title,
  description,
  wide = false,
  closeOnSuccess = true,
  cancelText = '取消',
  onDone,
  ...form
}: FormDialogProps<In, Out, Data>) {
  const [pending, setPending] = useState(false)
  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent
        className={cn(
          'max-h-[90svh] overflow-y-auto',
          wide ? 'sm:max-w-3xl' : 'sm:max-w-xl'
        )}
        onInteractOutside={(event) => event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription asChild>
            <div>{description}</div>
          </DialogDescription>
        </DialogHeader>
        <ApiForm
          {...form}
          onPendingChange={setPending}
          onDone={(result) => {
            onDone?.(result)
            if (closeOnSuccess) onClose()
          }}
          secondaryAction={(isPending) => (
            <Button
              type='button'
              variant='outline'
              disabled={isPending}
              onClick={onClose}
            >
              {cancelText}
            </Button>
          )}
        />
      </DialogContent>
    </Dialog>
  )
}
