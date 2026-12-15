import { Skeleton } from '../../../components/ui/skeleton';
import { useTranslations } from '../../../lib/i18n';

export function CatalogLoading({ view = 'list' }: { view?: 'list' | 'table' }) {
  const t = useTranslations('catalog');
  if (view === 'table')
    return (
      <div
        aria-busy="true"
        aria-label={t('models')}
        className="rounded-[22px] bg-card p-5 ambient-card"
      >
        <Skeleton className="mb-3 h-10 w-full rounded-xl" />
        {Array.from({ length: 8 }, (_, index) => (
          <div
            key={index}
            className="flex h-16 items-center gap-3 border-b border-divider last:border-b-0"
          >
            <Skeleton className="size-10 shrink-0 rounded-xl" />
            <Skeleton className="h-4 w-1/3" />
          </div>
        ))}
      </div>
    );
  return (
    <div aria-busy="true" aria-label={t('models')}>
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 xl:grid-cols-3" aria-hidden="true">
        {Array.from({ length: 9 }, (_, index) => (
          <div key={index} className="overflow-hidden rounded-[22px] bg-card ambient-card">
            <Skeleton className="h-[184px] w-full rounded-none" />
            <div className="space-y-2.5 p-5">
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-3 w-1/2" />
              <Skeleton className="h-3 w-full" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
