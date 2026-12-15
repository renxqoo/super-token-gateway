import type { ReactNode } from 'react';
import { Minus, Plus } from 'lucide-react';
import { cn } from '../../lib/cn';

export function FaqList({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      data-faq-list
      className={cn(
        'overflow-hidden rounded-[26px] bg-white px-6 py-2 shadow-[0_10px_36px_rgba(15,23,42,0.05)] divide-y divide-slate-100 sm:px-8 dark:bg-card dark:divide-divider dark:shadow-[0_12px_36px_rgba(0,0,0,0.36)]',
        className,
      )}
    >
      {children}
    </div>
  );
}

export function FaqItem({
  question,
  children,
  index,
  defaultOpen,
}: {
  question: ReactNode;
  children: ReactNode;
  index?: number;
  defaultOpen?: boolean;
}) {
  const formattedIndex = typeof index === 'number' ? String(index + 1).padStart(2, '0') : undefined;
  return (
    <details
      open={defaultOpen}
      className="group -mx-6 px-6 py-5 transition-colors open:bg-[#F8FAFC] sm:-mx-8 sm:px-8 dark:open:bg-surface-low/40"
    >
      <summary
        data-index={formattedIndex}
        className={cn(
          'flex cursor-pointer list-none items-center justify-between gap-4 text-start font-heading text-[16px] leading-snug font-semibold text-[#0B0E14] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring dark:text-foreground [&::-webkit-details-marker]:hidden',
          formattedIndex &&
            'before:font-mono-tabular before:me-1 before:w-5 before:shrink-0 before:text-[13px] before:font-normal before:text-[#94A3B8] before:content-[attr(data-index)]',
        )}
      >
        {question}
        <span
          aria-hidden="true"
          className="ms-auto inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-[#F3F5F8] text-[#0B0E14] transition-colors group-hover:bg-surface-container dark:bg-surface-low dark:text-foreground"
        >
          <Plus className="size-3.5 group-open:hidden" />
          <Minus className="hidden size-3.5 group-open:block" />
        </span>
      </summary>
      <div
        className={cn(
          'pt-3 pe-8 text-[14px] leading-[1.6] text-[#475569] dark:text-muted-foreground [&_p:first-child]:mt-0 [&_p:last-child]:mb-0',
          formattedIndex && 'ps-10',
        )}
      >
        {children}
      </div>
    </details>
  );
}
