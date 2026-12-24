import { type ReactNode, useEffect } from 'react'
import { type z } from 'zod'
import {
  type DefaultValues,
  type FieldValues,
  type UseFormReturn,
  useForm,
} from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { Loader2 } from 'lucide-react'
import { type WriteResult } from '@/api/http'
import { cn } from '@/lib/utils'
import { useApiMutation } from '@/hooks/use-api-mutation'
import { Button } from '@/components/ui/button'
import { Form } from '@/components/ui/form'
import { ErrorAlert } from '@/components/display/error-alert'

export type ApiFormProps<In extends FieldValues, Out, Data> = {
  schema: z.ZodType<Out, In>
  defaultValues: DefaultValues<In>
  onSubmit: (values: Out) => Promise<WriteResult<Data>>
  successText: string
  pendingText?: string
  submitText?: string
  destructive?: boolean
  refresh?: string[]
  resetOnDone?: boolean
  onDone?: (result: WriteResult<Data>) => void
  onPendingChange?: (pending: boolean) => void
  onEdit?: () => void
  className?: string
  submitFullWidth?: boolean
  secondaryAction?: (pending: boolean) => ReactNode
  children: (form: UseFormReturn<In, unknown, Out>) => ReactNode
}

export function ApiForm<In extends FieldValues, Out, Data>({
  schema,
  defaultValues,
  onSubmit,
  successText,
  pendingText,
  submitText = '保存',
  destructive = false,
  refresh,
  resetOnDone = false,
  onDone,
  onPendingChange,
  onEdit,
  className,
  submitFullWidth = false,
  secondaryAction,
  children,
}: ApiFormProps<In, Out, Data>) {
  const form = useForm<In, unknown, Out>({
    resolver: zodResolver(schema),
    defaultValues,
  })
  useEffect(() => {
    if (!onEdit) return
    return form.subscribe({
      formState: { values: true },
      callback: ({ name }) => {
        if (name) onEdit()
      },
    })
  }, [form, onEdit])
  const mutation = useApiMutation({
    mutationFn: async (values: Out) => {
      onPendingChange?.(true)
      try {
        return await onSubmit(values)
      } finally {
        onPendingChange?.(false)
      }
    },
    successText,
    pendingText,
    refresh,
    inlineError: true,
    onDone: (result) => {
      if (resetOnDone) form.reset()
      onDone?.(result)
    },
  })

  return (
    <Form {...form}>
      <form
        noValidate
        className={cn('space-y-4', className)}
        onSubmit={(event) => {
          event.stopPropagation()
          void form.handleSubmit((values) => {
            if (!mutation.isPending) mutation.mutate(values)
          })(event)
        }}
      >
        <fieldset
          disabled={mutation.isPending}
          className='grid min-w-0 gap-4 sm:grid-cols-2 [&>.full]:sm:col-span-2'
        >
          {children(form)}
        </fieldset>
        {mutation.isError && <ErrorAlert error={mutation.error} write />}
        <div
          className={cn(
            'flex gap-2',
            submitFullWidth ? 'w-full flex-col' : 'justify-end'
          )}
        >
          {secondaryAction?.(mutation.isPending)}
          <Button
            type='submit'
            variant={destructive ? 'destructive' : 'default'}
            className={submitFullWidth ? 'w-full' : undefined}
            disabled={mutation.isPending}
          >
            {mutation.isPending && <Loader2 className='animate-spin' />}
            {submitText}
          </Button>
        </div>
      </form>
    </Form>
  )
}
