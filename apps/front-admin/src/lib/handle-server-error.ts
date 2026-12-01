import { toast } from 'sonner'
import { describeError } from './api-error'

export function handleServerError(error: unknown) {
  const { message, code } = describeError(error)
  toast.error(message, code ? { description: code } : undefined)
}
