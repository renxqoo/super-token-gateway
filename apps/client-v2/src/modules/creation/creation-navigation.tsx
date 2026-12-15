'use client';

import { useFormattingLocale, useTranslations } from '../../lib/i18n';
import { Link, useRouter } from '../../lib/navigation';
import { creationHref, type CreationData } from './contract';
import { ModelSelector } from './model-selector';

export function CreationNavigation({ data, locked }: { data: CreationData; locked: boolean }) {
  const t = useTranslations('catalog');
  const studio = useTranslations('studioPage');
  const media = useTranslations('mediaStudio');
  const router = useRouter();
  const formattingLocale = useFormattingLocale();
  const selected = data.selectedModel?.slug ?? '';
  if (data.models.length === 0 && !data.hasPrevPage && !data.hasNextPage)
    return (
      <div className="grid justify-items-center gap-4 text-center">
        <p role="status" className="text-sm text-on-surface-variant">
          {studio('noIntegration')}
        </p>
        <Link
          href={`/models?category=${data.kind}`}
          className="inline-flex min-h-11 items-center rounded-full bg-primary px-5 text-sm font-semibold text-primary-foreground focus-visible:outline-2 focus-visible:outline-ring"
        >
          {t('allModels')}
        </Link>
      </div>
    );
  return (
    <fieldset disabled={locked} className="grid min-w-0 gap-3.5">
      <legend className="sr-only">{t('models')}</legend>
      <ModelSelector
        key={JSON.stringify([data.query, locked])}
        total={data.totalModels}
        models={data.models}
        selected={data.selectedModel}
        disabled={locked}
        onSelect={(model) =>
          router.push(creationHref({ ...data.query, kind: data.kind, model }, data.route))
        }
      />
      {(data.hasPrevPage || data.hasNextPage) && (
        <nav
          className="flex items-center justify-between gap-2 text-xs text-on-surface-variant"
          aria-label={t('models')}
        >
          <button
            type="button"
            disabled={!data.hasPrevPage || locked}
            className="min-h-8 rounded-full px-2.5 font-medium hover:bg-surface-low hover:text-foreground disabled:opacity-35"
            onClick={() =>
              router.push(
                creationHref(
                  {
                    ...data.query,
                    kind: data.kind,
                    model: selected,
                    page: data.page - 1,
                  },
                  data.route,
                ),
              )
            }
          >
            {media('previous')}
          </button>
          <span className="font-mono-tabular">
            {media('page', { page: new Intl.NumberFormat(formattingLocale).format(data.page) })}
          </span>
          <button
            type="button"
            disabled={!data.hasNextPage || locked}
            className="min-h-8 rounded-full px-2.5 font-medium hover:bg-surface-low hover:text-foreground disabled:opacity-35"
            onClick={() =>
              router.push(
                creationHref(
                  {
                    ...data.query,
                    kind: data.kind,
                    model: selected,
                    page: data.page + 1,
                  },
                  data.route,
                ),
              )
            }
          >
            {media('next')}
          </button>
        </nav>
      )}
    </fieldset>
  );
}
