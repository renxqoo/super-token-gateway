import * as React from 'react'
import { Slot } from '@radix-ui/react-slot'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '../lib/utils'

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg text-[13px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand-primary)] aria-invalid:border-[var(--status-danger)]",
  {
    variants: {
      variant: {
        default:
          'bg-[var(--brand-primary)] text-[var(--text-on-brand)] shadow-xs hover:bg-[var(--brand-primary-hover)] font-semibold',
        ink: 'bg-[var(--text-primary)] text-[var(--bg-surface)] shadow-xs hover:opacity-90 font-semibold',
        soft: 'border border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand-on-soft)] hover:opacity-90 font-medium',
        destructive:
          'bg-[var(--status-danger)] text-white shadow-xs hover:opacity-92 font-semibold',
        outline:
          'border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] shadow-xs hover:bg-[var(--bg-surface-subtle)] hover:text-[var(--text-primary)]',
        secondary:
          'border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)]',
        ghost:
          'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] hover:text-[var(--text-primary)]',
        link: 'text-[var(--brand-text)] underline-offset-4 hover:underline',
      },
      size: {
        default: 'h-9 px-3.5 py-2 has-[>svg]:px-3',
        sm: 'h-8 rounded-lg gap-1.5 px-3 text-[12px] has-[>svg]:px-2.5',
        lg: 'h-10 rounded-lg px-5 text-[13.5px] has-[>svg]:px-4',
        icon: 'size-9',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  }
)

function Button({
  className,
  variant,
  size,
  asChild = false,
  ...props
}: React.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
  }) {
  const Comp = asChild ? Slot : 'button'

  return (
    <Comp
      data-slot='button'
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
