import type { ComponentProps } from 'react';
import { cn } from '../../../lib/cn';

export function CatalogCardFrame({ className, ...props }: ComponentProps<'li'>) {
  return (
    <li
      className={cn(
        'min-w-0 rounded-2xl bg-surface-lowest text-card-foreground shadow-[0_6px_24px_rgba(15,23,42,0.06)] transition-all duration-300 hover:-translate-y-1 hover:shadow-[0_14px_36px_rgba(15,23,42,0.10)] dark:bg-card dark:shadow-[0_12px_36px_rgba(0,0,0,0.36)] dark:hover:shadow-[0_18px_44px_rgba(0,0,0,0.52)]',
        className,
      )}
      {...props}
    />
  );
}
