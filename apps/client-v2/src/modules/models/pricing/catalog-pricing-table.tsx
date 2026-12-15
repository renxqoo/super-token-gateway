'use client';

import { Table } from '../../../components/ui/table';
import { cn } from '../../../lib/cn';
import { formatLocalizedInteger, useFormattingLocale, useTranslations } from '../../../lib/i18n';
import type { CoreModelPricing, ModelPricingModel } from '../public-model-pricing-contract';
import type { ModelPricingTableProps } from './model-pricing-table';
import { PricingModelIdentity } from './model-pricing-metadata';
import { PriceCell } from './price-cell';
import { createPricingRates, type PricingRate, type PricingSummary } from './pricing-data';

export function CatalogPricingTable({
  models,
  pricing,
  className,
  unavailableModelIds = [],
  showUnits = false,
}: ModelPricingTableProps) {
  const t = useTranslations('catalog');
  const content = useTranslations('cmsModel');
  const errors = useTranslations('auth.errors');
  const prices = new Map(
    pricing.status === 'available' ? pricing.models.map((price) => [price.modelId, price]) : [],
  );
  if (!models?.length)
    return (
      <p role="status" className={cn('p-6 text-sm', className)}>
        {models === null ? errors('network') : content('noContent')}
      </p>
    );
  return (
    <div className={cn('min-w-0', className)}>
      {(pricing.status === 'unavailable' || unavailableModelIds.length > 0) && (
        <p role="status" className="px-5 py-3 text-xs text-muted-foreground">
          {errors('network')}
        </p>
      )}
      <Table
        tabIndex={0}
        containerClassName="rounded-xl border border-border bg-card"
        className="min-w-[640px] table-fixed text-sm text-muted-foreground [&_th]:border-border [&_td]:border-border [&_th]:bg-transparent [&_th]:px-5 [&_td]:px-5 [&_th]:py-3 [&_td]:py-3 [&_th]:text-sm [&_th]:font-normal [&_thead_th]:bg-background/40 [&_tbody_tr]:transition-colors [&_tbody_tr]:hover:bg-secondary [&_tbody_tr:last-child>*]:border-b-0 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        <caption className="sr-only">{content('pricing')}</caption>
        <thead>
          <tr>
            <th scope="col" className="w-48 text-start md:w-60">
              {t('models')}
            </th>
            <th scope="col" className="text-end">
              <span
                title={t('quoteUnit', { amount: '' }).trim()}
                className="underline decoration-dotted underline-offset-4"
              >
                {t('input')}
              </span>
            </th>
            <th scope="col" className="text-end">
              <span
                title={t('quoteUnit', { amount: '' }).trim()}
                className="underline decoration-dotted underline-offset-4"
              >
                {t('output')}
              </span>
            </th>
            <th scope="col" className="w-36 text-end md:w-44">
              {t('context')}
            </th>
          </tr>
        </thead>
        <tbody>
          {models.map((model) => (
            <CatalogPricingRow
              key={model.id}
              model={model}
              price={prices.get(model.modelId)}
              showUnits={showUnits}
            />
          ))}
        </tbody>
      </Table>
    </div>
  );
}

function CatalogPricingRow({
  model,
  price,
  showUnits,
}: {
  model: ModelPricingModel;
  price: CoreModelPricing | undefined;
  showUnits: boolean;
}) {
  const locale = useFormattingLocale();
  const detail = useTranslations('modelDetail');
  const rates = createPricingRates(price?.rows ?? []);
  const input = rates.filter((rate) => rate.category === 'input');
  const output = rates.filter((rate) => rate.category !== 'input');
  const context =
    model.contextWindowTokens == null
      ? null
      : formatLocalizedInteger(model.contextWindowTokens, locale);
  return (
    <tr>
      <th
        scope="row"
        className="text-start align-middle [&_a]:font-normal [&_a]:text-foreground [&_a]:no-underline [&_a]:hover:text-highlight [&_img]:rounded-md"
      >
        <PricingModelIdentity model={model} publicName={price?.modelName} />
      </th>
      <CatalogRateCell
        name={model.name}
        rates={input}
        summaries={price?.summaries ?? []}
        showUnits={showUnits}
      />
      <CatalogRateCell
        name={model.name}
        rates={output}
        summaries={price?.summaries ?? []}
        showUnits={showUnits}
      />
      <td className="text-end tabular-nums">
        <bdi title={context === null ? undefined : detail('tokenCount', { value: context })}>
          {context ?? '—'}
        </bdi>
      </td>
    </tr>
  );
}

function CatalogRateCell({
  name,
  rates,
  summaries,
  showUnits,
}: {
  name: string;
  rates: readonly PricingRate[];
  summaries: readonly PricingSummary[];
  showUnits: boolean;
}) {
  return (
    <td className="text-end">
      {rates.length > 0 ? (
        <PriceCell name={name} rates={rates} summaries={summaries} compact showUnits={showUnits} />
      ) : (
        '—'
      )}
    </td>
  );
}
