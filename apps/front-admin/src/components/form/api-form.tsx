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
  fullWidthSubmit?: boolean
  submitIcon?: ReactNode
  footerClassName?: string
  refresh?: string[]
  resetOnDone?: boolean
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
  submitIcon,
  footerClassName,
  refresh,
  resetOnDone = false,
  onDone,
  onPendingChange,
  onEdit,
  className,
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
        <div className={cn('flex justify-end gap-2', footerClassName)}>
          {secondaryAction?.(mutation.isPending)}
          <Button
            type='submit'
            size={fullWidthSubmit ? 'lg' : 'default'}
            variant={destructive ? 'destructive' : 'default'}
            disabled={mutation.isPending}
            className={cn(fullWidthSubmit && 'w-full')}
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
