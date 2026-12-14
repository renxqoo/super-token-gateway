import type { ComponentProps } from 'react';
import { cn } from '../../lib/cn';

export function Table({
  className,
  containerClassName,
  variant = 'default',
  ...props
}: ComponentProps<'table'> & {
  containerClassName?: string;
  variant?: 'default' | 'bordered';
}) {
  return (
    <div
      data-slot="table-container"
      className={cn(
        'relative max-w-full overflow-x-auto [scrollbar-color:var(--border-strong)_transparent] [scrollbar-width:thin]',
        variant === 'bordered' && 'rounded-[22px] bg-card ambient-card',
        containerClassName,
      )}
    >
      <table
        className={cn(
          'w-full border-collapse text-start text-[13px] leading-5 whitespace-nowrap text-on-surface-variant [:where(&_th)]:[text-align:inherit] [&_th]:border-b [&_th]:border-divider [&_th]:px-3.5 [&_th]:py-3 [&_thead_th]:font-mono-tabular [&_thead_th]:text-[11px] [&_thead_th]:font-semibold [&_thead_th]:tracking-wider [&_thead_th]:text-text-tertiary [&_thead_th]:uppercase [&_td]:border-b [&_td]:border-divider [&_td]:px-3.5 [&_td]:py-3.5 [&_tbody_tr:last-child_td]:border-b-0 [&_tbody_tr]:transition-colors [&_tbody_tr:hover]:bg-surface-low/60 max-[681px]:[&_th]:px-2.5 max-[681px]:[&_td]:px-2.5',
          variant === 'bordered' &&
            'text-sm text-foreground [&_th]:px-4 [&_td]:px-4 [&_th]:py-3.5 [&_td]:py-4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
          className,
        )}
        {...props}
      />
    </div>
  );
}
