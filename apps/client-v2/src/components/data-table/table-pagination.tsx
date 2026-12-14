'use client';

import { Button } from '../ui/button';
import { Icon } from '../ui/icon';
import { useLocale, useTranslations } from '../../lib/i18n';
import { cn } from '../../lib/cn';

interface TablePaginationProps {
  page: number;
  size: number;
  total: string;
  maxPage: number;
  disabled?: boolean;
  onPageChange: (page: number) => void;
}

function pageNumbers(page: number, pages: number): (number | 'start' | 'end')[] {
  if (pages <= 7) return Array.from({ length: pages }, (_, index) => index + 1);
  if (page <= 4) return [1, 2, 3, 4, 5, 'end', pages];
  if (page >= pages - 3) return [1, 'start', pages - 4, pages - 3, pages - 2, pages - 1, pages];
  return [1, 'start', page - 1, page, page + 1, 'end', pages];
}

export function TablePagination({
  page,
  size,
  total,
  maxPage,
  disabled = false,
  onPageChange,
}: TablePaginationProps) {
  const t = useTranslations('console.pagination');
  const locale = useLocale();
  const count = BigInt(total);
  if (count < 10n) return null;
  const pageSize = BigInt(size);
  const offset = BigInt(page - 1) * pageSize;
  const first = offset >= count ? 0n : offset + 1n;
  const end = BigInt(page) * pageSize;
  const cappedEnd = end < count ? end : count;
  const last = first === 0n ? 0n : cappedEnd;
  const pages = (count + pageSize - 1n) / pageSize;
  const reachablePages = pages > BigInt(maxPage) ? maxPage : Number(pages);
  const formatter = new Intl.NumberFormat(locale);
  const pageLabel = (value: number) =>
    t('page', { page: formatter.format(value), pages: formatter.format(pages) });
  return (
    <div className="flex min-w-0 flex-col gap-3 border-t p-3 text-xs text-muted-foreground sm:flex-row sm:items-center sm:justify-between sm:px-5 sm:py-4">
      <span className="min-w-0 px-1 tabular-nums wrap-anywhere" role="status">
        {t('showing', {
          from: formatter.format(first),
          to: formatter.format(last),
          total: formatter.format(count),
        })}
      </span>
      <nav aria-label={pageLabel(page)} className="max-w-full overflow-x-auto">
        <ul className="flex w-max items-center gap-0.5">
          <li>
            <Button
              variant="ghost"
              size="icon"
              className="size-8 min-h-8 rounded-lg"
              disabled={disabled || page <= 1}
              aria-label={t('previous')}
              onClick={() => onPageChange(page - 1)}
            >
              <Icon name="chevron-left" className="rtl:rotate-180" />
            </Button>
          </li>
          {pageNumbers(Math.min(page, reachablePages), reachablePages).map((value) => (
            <li key={value}>
              {typeof value === 'number' ? (
                <Button
                  variant={value === page ? 'default' : 'ghost'}
                  className={cn(
                    'min-h-8 min-w-8 rounded-lg px-2 py-1 text-xs tabular-nums',
                    value === page && 'disabled:opacity-100',
                  )}
                  disabled={disabled || value === page}
                  aria-label={pageLabel(value)}
                  aria-current={value === page ? 'page' : undefined}
                  onClick={() => onPageChange(value)}
                >
                  <bdi>{formatter.format(value)}</bdi>
                </Button>
              ) : (
                <span aria-hidden="true" className="flex size-5 items-center justify-center">
                  …
                </span>
              )}
            </li>
          ))}
          <li>
            <Button
              variant="ghost"
              size="icon"
              className="size-8 min-h-8 rounded-lg"
              disabled={disabled || page >= reachablePages}
              aria-label={t('next')}
              onClick={() => onPageChange(page + 1)}
            >
              <Icon name="chevron-right" className="rtl:rotate-180" />
            </Button>
          </li>
        </ul>
      </nav>
    </div>
  );
}
