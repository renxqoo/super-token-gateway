import { toast } from 'sonner'
import { describeError, type ApiErrorInfo } from './api-error'

export function createServerErrorHandler(
  parseError: (error: unknown) => ApiErrorInfo = describeError
) {
  return function handleServerError(error: unknown) {
    const { message, code } = parseError(error)
    toast.error(message, code ? { description: code } : undefined)
  }
}

export function handleServerError(
  error: unknown,
  parseError: (error: unknown) => ApiErrorInfo = describeError
) {
  const { message, code } = parseError(error)
  toast.error(message, code ? { description: code } : undefined)
}
