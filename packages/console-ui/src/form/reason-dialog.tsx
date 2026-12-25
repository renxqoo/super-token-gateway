import { type ReactNode } from 'react'
import { z } from 'zod'
import { type ApiErrorInfo } from '../lib/api-error'
import { type WriteResult } from '../lib/http'
import { requiredText } from '../lib/validation'
import { TextareaField } from './fields'
import { FormDialog } from './form-dialog'

export type ReasonDialogProps = {
  title: string
  description: ReactNode
  submitText: string
  successText: string
  pendingText?: string
  destructive?: boolean
  maxLength?: number
  refresh?: string[]
  parseError?: (error: unknown) => ApiErrorInfo
  onClose: () => void
  onSubmit: (reason: string) => Promise<WriteResult<unknown>>
}

export function ReasonDialog({
  maxLength = 500,
  onSubmit,
  ...dialog
}: ReasonDialogProps) {
  return (
    <FormDialog
      {...dialog}
      schema={z.object({ reason: requiredText('原因', maxLength) })}
      defaultValues={{ reason: '' }}
      onSubmit={({ reason }) => onSubmit(reason)}
    >
      {({ control }) => (
        <div className='full'>
          <TextareaField control={control} name='reason' label='原因' />
        </div>
      )}
    </FormDialog>
  )
}
