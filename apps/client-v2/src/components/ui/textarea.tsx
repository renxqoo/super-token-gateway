import type { ComponentProps } from 'react';
import { cn } from '../../lib/cn';

export function Textarea({ className, ...props }: ComponentProps<'textarea'>) {
  return (
    <textarea
      className={cn(
        'block w-full resize-y rounded-xl border border-transparent bg-surface-low px-3.5 py-2.5 text-sm text-foreground placeholder:text-text-tertiary transition-all focus:border-brand-sky/40 focus:bg-surface-lowest focus:ring-2 focus:ring-brand-sky/20 disabled:cursor-not-allowed disabled:opacity-50',
        className,
      )}
      {...props}
    />
  );
}
