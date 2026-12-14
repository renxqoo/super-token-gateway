import { headingModel } from '../model-heading';
import { useTranslations } from '../../../lib/i18n';
import type { ModelCatalogResource } from '../model-catalog-contract';
import type { PublishedModel } from '../published-model-contract';
import { ModelDetailRates } from './model-detail-rates';

export function ModelPricingPanel({
  model,
  catalog,
  formattingLocale: locale,
}: {
  model: PublishedModel;
  catalog: ModelCatalogResource;
  formattingLocale: string;
}) {
  const content = useTranslations('modelSections');
  const errors = useTranslations('auth.errors');
  const catalogMessages = useTranslations('catalog');
  const detail = catalog.status === 'available' ? catalog.detail : null;
  return (
    <div className="min-w-0">
      <h2 className="font-heading text-xl leading-tight font-bold tracking-tight text-foreground sm:text-2xl">
        {content('pricingTitle', headingModel(model.name))}
      </h2>
      <div className="mt-5">
        {catalog.status === 'unavailable' && (
          <p role="status" className="mb-4 text-sm text-muted-foreground">
            {errors('network')}
          </p>
        )}
        <div className="overflow-hidden rounded-2xl bg-surface-low/55 [&_thead_th]:whitespace-nowrap">
          <ModelDetailRates
            key={model.modelId}
            modelName={model.name}
            groups={detail?.priceGroups ?? []}
            formattingLocale={locale}
            missingPrice={
              catalog.status === 'unavailable' || detail?.pricingStatus === 'unavailable'
                ? '—'
                : catalogMessages('directory.noPrice')
            }
          />
        </div>
      </div>
    </div>
  );
}
