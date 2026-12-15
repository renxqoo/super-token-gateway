import type { ComponentProps } from 'react';
import { LoaderIcon } from 'lucide-react';
import { cn } from '../../lib/cn';

export function Spinner({ className, ...props }: ComponentProps<'svg'>) {
  return (
    <LoaderIcon
      role="status"
      aria-label="Loading"
      className={cn('size-4 animate-spin', className)}
      {...props}
    />
  );
}
