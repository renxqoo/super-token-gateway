import * as React from 'react'
import { Eye, EyeOff } from 'lucide-react'
import { cn } from '../lib/utils'
import { Button } from '../ui/button'

export type PasswordInputProps = Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  'type'
> & {
  ref?: React.Ref<HTMLInputElement>
  inputClassName?: string
}

export function PasswordInput({
  className,
  inputClassName,
  disabled,
  ref,
  ...props
}: PasswordInputProps) {
  const [showPassword, setShowPassword] = React.useState(false)

  return (
    <div className={cn('relative rounded-lg', className)}>
      <input
        type={showPassword ? 'text' : 'password'}
        className={cn(
          'flex h-9 w-full min-w-0 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-1.5 ps-3 pe-9 text-[13px] text-[var(--text-primary)] shadow-xs transition-[color,border-color,box-shadow] outline-none placeholder:text-[var(--text-muted)] hover:border-[var(--border-strong)] focus-visible:border-[var(--brand-primary)] focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]/20 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-[var(--status-danger)] aria-invalid:ring-2 aria-invalid:ring-[var(--status-danger)]/20',
          inputClassName
        )}
        ref={ref}
        disabled={disabled}
        {...props}
      />
      <Button
        type='button'
        size='icon'
        variant='ghost'
        disabled={disabled}
        className='absolute inset-e-1.5 top-1/2 size-7 -translate-y-1/2 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)]'
        onClick={() => setShowPassword((prev) => !prev)}
      >
        {showPassword ? <Eye size={16} /> : <EyeOff size={16} />}
        <span className='sr-only'>
          {showPassword ? '隐藏密码' : '显示密码'}
        </span>
      </Button>
    </div>
  )
}
