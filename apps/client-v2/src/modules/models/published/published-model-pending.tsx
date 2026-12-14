import { getTranslations } from 'next-intl/server';
import { Container } from '../../../components/ui/container';
import { Skeleton } from '../../../components/ui/skeleton';
import type { PublishedModel } from '../published-model-contract';
import { ModelDetailHero } from './published-model-hero';
import { heroShaderClass } from './published-model-detail-chrome';
import { ModelIntroduction } from './model-introduction';

export async function PublishedModelPending({
  model,
  locale,
  formattingLocale,
  catalogHref,
}: {
  model: PublishedModel;
  locale: string;
  formattingLocale: string;
  catalogHref?: string;
}) {
  const [t, reference, catalog, messages] = await Promise.all([
    getTranslations({ locale, namespace: 'modelDetail' }),
    getTranslations({ locale, namespace: 'cmsModel' }),
    getTranslations({ locale, namespace: 'catalog' }),
    getTranslations({ locale }),
  ]);
  const kind = model.modelKind;
  return (
    <main
      id="main"
      aria-busy="true"
      className="@container relative min-h-[60vh] overflow-x-clip bg-surface"
      data-model-kind={kind}
    >
      <div className={`${heroShaderClass(kind)} relative overflow-hidden pt-28 pb-22 text-white`}>
        <div className="relative z-10 mx-auto max-w-[1240px] px-6">
          <ModelDetailHero
            model={model}
            modelId={model.modelId}
            kind={kind}
            locale={locale}
            formattingLocale={formattingLocale}
            catalogHref={catalogHref}
            hasTrial={false}
            pending
            hasGuide={false}
            t={t}
            reference={reference}
            price={
              <div
                role="status"
                className="rounded-3xl bg-surface-lowest p-7 text-foreground ambient-shadow-lg"
              >
                <p className="text-xs text-muted-foreground">{catalog('loadingMore')}</p>
                <Skeleton className="mt-2 h-7 w-32" />
              </div>
            }
          />
        </div>
      </div>
      <Container width="content" className="model-detail-page relative pb-20">
        <div className="mt-8" id="overview">
          <ModelIntroduction
            model={model}
            tags={model.tags}
            t={t}
            messages={messages}
            formattingLocale={formattingLocale}
          />
        </div>
      </Container>
    </main>
  );
}
