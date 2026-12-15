import type { ComponentProps } from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/cn';

const containerVariants = cva('mx-auto w-full px-6', {
  variants: {
    width: {
      content: 'max-w-[1240px]',
      page: 'max-w-[1240px]',
      wide: 'max-w-[1280px]',
      home: 'max-w-[1240px]',
      shell: 'max-w-[1240px]',
    },
  },
  defaultVariants: { width: 'content' },
});

export function Container({
  width,
  className,
  ...props
}: ComponentProps<'div'> & VariantProps<typeof containerVariants>) {
  return <div className={cn(containerVariants({ width }), className)} {...props} />;
}
