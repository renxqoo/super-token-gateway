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
import { ErrorAlert } from '../display/error-alert'
import { useApiMutation } from '../hooks/use-api-mutation'
import { type ApiErrorInfo } from '../lib/api-error'
import { type WriteResult } from '../lib/http'
import { cn } from '../lib/utils'
import { Button } from '../ui/button'
import { Form } from '../ui/form'

export type ApiFormProps<In extends FieldValues, Out, Data> = {
  schema: z.ZodType<Out, In>
  defaultValues: DefaultValues<In>
  onSubmit: (values: Out) => Promise<WriteResult<Data>>
  successText: string
  pendingText?: string
  submitText?: string
  destructive?: boolean
  fullWidthSubmit?: boolean
  submitFullWidth?: boolean
  submitIcon?: ReactNode
  footerClassName?: string
  refresh?: string[]
  resetOnDone?: boolean
  parseError?: (error: unknown) => ApiErrorInfo
  onDone?: (result: WriteResult<Data>) => void
  onPendingChange?: (pending: boolean) => void
  onEdit?: () => void
  className?: string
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
  fullWidthSubmit = false,
  submitFullWidth = false,
  submitIcon,
  footerClassName,
  refresh,
  resetOnDone = false,
  parseError,
  onDone,
  onPendingChange,
  onEdit,
  className,
  secondaryAction,
  children,
}: ApiFormProps<In, Out, Data>) {
  const isFullWidth = fullWidthSubmit || submitFullWidth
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
    parseError,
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
        {mutation.isError && (
          <ErrorAlert error={mutation.error} write parseError={parseError} />
        )}
        <div
          className={cn(
            'flex gap-2',
            isFullWidth ? 'w-full flex-col' : 'justify-end',
            footerClassName
          )}
        >
          {secondaryAction?.(mutation.isPending)}
          <Button
            type='submit'
            size={fullWidthSubmit ? 'lg' : 'default'}
            variant={destructive ? 'destructive' : 'default'}
            disabled={mutation.isPending}
            className={cn(isFullWidth && 'w-full')}
          >
            {mutation.isPending && <Loader2 className='animate-spin' />}
            <span>{submitText}</span>
            {!mutation.isPending && submitIcon}
          </Button>
        </div>
      </form>
    </Form>
  )
}
