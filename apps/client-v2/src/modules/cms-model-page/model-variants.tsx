'use client';

import { useTranslations } from 'next-intl';
import type { ModelPageContent } from '../model-content';

export function ModelVariants({ page }: { page: ModelPageContent }) {
  const t = useTranslations('cmsModel');
  if (page.variants.length === 0) return null;
  return (
    <section id="model-variants" aria-labelledby="model-variants-title" className="scroll-mt-24">
      <h2 id="model-variants-title" className="text-2xl font-medium tracking-tight">
        {t('modelVariants')}
      </h2>
      {page.serviceStatus !== 'available' && (
        <p className="mt-3 max-w-4xl text-sm leading-7 text-muted-foreground">
          {t('variantNotice')}
        </p>
      )}
      <div className={`mt-5 grid gap-4 ${page.variants.length > 1 ? 'md:grid-cols-3' : ''}`}>
        {page.variants.map((variant) => (
          <article key={variant.key} className="flex min-w-0 flex-col rounded-2xl border p-5">
            <h3 className="font-medium">
              <bdi>{variant.label}</bdi>
            </h3>
            {variant.description && (
              <p className="mt-3 text-sm leading-7 text-muted-foreground">{variant.description}</p>
            )}
            <dl className="mt-4 text-xs">
              <dt className="text-muted-foreground">
                {t(page.serviceStatus === 'available' ? 'modelMapping' : 'referenceName')}
              </dt>
              <dd className="mt-2 font-code wrap-anywhere">
                <bdi translate="no">{variant.modelId}</bdi>
              </dd>
            </dl>
          </article>
        ))}
      </div>
    </section>
  );
}
