import { Copy, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Label } from '../ui/label'

export type IdempotencyFieldProps = {
  id: string
  value: string
  onChange: (value: string) => void
  onRegenerate: () => void
  label?: string
  disabled?: boolean
  required?: boolean
}

export function IdempotencyField({
  id,
  value,
  onChange,
  onRegenerate,
  label = '幂等键 (Idempotency-Key)',
  disabled = false,
  required = true,
}: IdempotencyFieldProps) {
  return (
    <div className='grid gap-1.5'>
      <div className='flex items-center justify-between gap-2'>
        <Label htmlFor={id}>{label}</Label>
        <button
          type='button'
          disabled={disabled}
          onClick={onRegenerate}
          className='inline-flex items-center gap-1 text-[12px] font-medium text-[var(--brand-text)] hover:underline disabled:opacity-50'
        >
          <RefreshCw className='size-3' aria-hidden='true' />
          <span>重新生成</span>
        </button>
      </div>
      <div className='flex min-w-0 items-center gap-2'>
        <Input
          id={id}
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
          className='font-mono-tabular min-w-0 flex-1 bg-[var(--bg-surface-subtle)] text-[12px] text-[var(--text-secondary)]'
          spellCheck={false}
          required={required}
        />
        <Button
          type='button'
          size='sm'
          variant='outline'
          disabled={disabled}
          aria-label='复制幂等键'
          onClick={() => {
            void navigator.clipboard
              .writeText(value)
              .then(() => toast.success('幂等键已复制'))
              .catch(() => toast.error('复制失败'))
          }}
        >
          <Copy className='size-3.5' aria-hidden='true' />
          <span>复制</span>
        </Button>
      </div>
    </div>
  )
}
