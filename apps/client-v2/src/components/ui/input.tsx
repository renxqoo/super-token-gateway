'use client';

import { Input as InputPrimitive } from '@base-ui/react/input';
import { cn } from '../../lib/cn';

type InputProps = Omit<InputPrimitive.Props, 'className'> & { className?: string };

export function Input({ className, ...props }: InputProps) {
  return (
    <InputPrimitive
      className={cn(
        'h-11 rounded-xl border border-transparent bg-surface-low px-3.5 py-2.5 text-sm text-foreground placeholder:text-text-tertiary transition-all hover:bg-surface-tonal focus:border-brand-sky/40 focus:bg-surface-lowest focus:ring-2 focus:ring-brand-sky/20 dark:border-border/75 dark:hover:border-border',
        className,
      )}
      {...props}
    />
  );
}
