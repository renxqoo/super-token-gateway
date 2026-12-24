import { CircleAlert } from 'lucide-react'
import { describeError } from '@/lib/api-error'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'

type ErrorAlertProps = {
  error: unknown
  write?: boolean
  onRetry?: () => void
}

export function ErrorAlert({ error, write, onRetry }: ErrorAlertProps) {
  const { message, code, outcomeUnknown } = describeError(error)
  return (
    <Alert variant='destructive'>
      <CircleAlert />
      <AlertTitle>{message}</AlertTitle>
      <AlertDescription>
        {code && (
          <span className='font-mono-tabular text-[11.5px]'>{code}</span>
        )}
        {write && outcomeUnknown && (
          <p>
            无法确认操作是否已生效。请不要修改内容，直接重试；如需关闭，请先核对相关记录。
          </p>
        )}
        {onRetry && (
          <Button
            size='sm'
            variant='outline'
            onClick={onRetry}
            className='mt-1'
          >
            重试
          </Button>
        )}
      </AlertDescription>
    </Alert>
  )
}
