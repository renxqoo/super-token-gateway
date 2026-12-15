'use client';

import { CatalogPricingTable } from './catalog-pricing-table';
import { Table } from '../../../components/ui/table';
import { cn } from '../../../lib/cn';
import { useTranslations } from '../../../lib/i18n';
import type {
  CoreModelPricing,
  ModelPricingModel,
  PublicModelPricing,
} from '../public-model-pricing-contract';
import { createPricingRates } from './pricing-data';
import { PriceCell } from './price-cell';
import { ModelCapabilities } from '../capabilities/model-capabilities';
import { getModelCapabilities } from '../capabilities/model-capability-data';
import {
  PricingModelIdentity,
  PricingModelFacts,
  type PricingColumns,
} from './model-pricing-metadata';

const pricingLayout = {
  container: 'max-h-[560px] overflow-auto overscroll-contain max-md:max-h-[440px]',
  table: 'min-w-[1000px] table-fixed [&_thead_th]:sticky [&_thead_th]:top-0 [&_thead_th]:z-10',
  columns: {
    model: 'w-[260px]',
    input: 'w-[160px]',
    output: 'w-[160px]',
    price: 'w-[220px]',
    provider: 'w-[130px]',
    context: 'w-[90px]',
    maxOutput: 'w-[140px]',
    capabilities: 'w-[120px]',
  },
};

export interface ModelPricingTableProps {
  models: readonly ModelPricingModel[] | null;
  pricing: PublicModelPricing;
  className?: string;
  variant?: 'full' | 'catalog';
  showModalities?: boolean;
  showUnits?: boolean;
  unavailableModelIds?: readonly string[];
}

export function ModelPricingTable(props: ModelPricingTableProps) {
  return props.variant === 'catalog' ? (
    <CatalogPricingTable {...props} />
  ) : (
    <FullPricingTable {...props} />
  );
}

function FullPricingTable({
  models,
  pricing,
  className,
  showModalities = true,
  unavailableModelIds = [],
}: ModelPricingTableProps) {
  const content = useTranslations('cmsModel');
  const layout = pricingLayout;
  const catalog = useTranslations('catalog');
  const errors = useTranslations('auth.errors');
  const detail = useTranslations('modelDetail.overview');
  const byId = new Map(
    pricing.status === 'available' ? pricing.models.map((quote) => [quote.modelId, quote]) : [],
  );
  if (!models?.length)
    return (
      <p
        role="status"
        className={cn(
          'rounded-2xl border border-border bg-background p-8 text-sm text-muted-foreground',
          className,
        )}
      >
        {models === null ? errors('network') : content('noContent')}
      </p>
    );
  const columns = {
    provider: models.some((model) => model.developer.length > 0),
    context: models.some((model) => model.contextWindowTokens !== undefined),
    maxOutput: models.some((model) => model.maxOutputTokens !== undefined),
    capabilities: models.some((model) =>
      getModelCapabilities(model).some((entry) => entry.published),
    ),
  };
  return (
    <div className={cn('min-w-0', className)}>
      {(pricing.status === 'unavailable' || unavailableModelIds.length > 0) && (
        <p role="status" className="mb-4 text-sm text-muted-foreground">
          {errors('network')}
        </p>
      )}
      <Table
        variant="bordered"
        tabIndex={0}
        containerClassName={layout.container}
        className={layout.table}
      >
        <caption className="sr-only">{content('pricing')}</caption>
        <thead>
          <tr>
            <th scope="col" className={cn(layout.columns.model, 'text-start')}>
              {catalog('models')}
            </th>
            <th scope="col" className={cn(layout.columns.input, 'text-center')}>
              {catalog('input')}
            </th>
            <th scope="col" className={cn(layout.columns.output, 'text-center')}>
              {catalog('output')}
            </th>
            <th scope="col" className={cn(layout.columns.price, 'text-center')}>
              {content('priceAmount')}
            </th>
            {columns.provider && (
              <th scope="col" className={cn(layout.columns.provider, 'text-center')}>
                {catalog('provider')}
              </th>
            )}
            {columns.context && (
              <th scope="col" className={cn(layout.columns.context, 'text-center')}>
                {catalog('context')}
              </th>
            )}
            {columns.maxOutput && (
              <th scope="col" className={cn(layout.columns.maxOutput, 'text-center')}>
                {detail('maxOutput')}
              </th>
            )}
            {columns.capabilities && (
              <th scope="col" className={cn(layout.columns.capabilities, 'text-center')}>
                {catalog('publishedFilters.capability')}
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {models.map((model) => (
            <ModelPricingRow
              key={model.id}
              model={model}
              quote={byId.get(model.modelId)}
              unavailable={
                pricing.status === 'unavailable' || unavailableModelIds.includes(model.modelId)
              }
              columns={columns}
              showModalities={showModalities}
            />
          ))}
        </tbody>
      </Table>
    </div>
  );
}

function ModelPricingRow({
  model,
  quote,
  unavailable,
  columns,
  showModalities,
}: {
  model: ModelPricingModel;
  quote?: CoreModelPricing;
  unavailable: boolean;
  columns: PricingColumns;
  showModalities: boolean;
}) {
  const rates = createPricingRates(quote?.rows ?? []);
  const groups = [
    { key: 'input', rates: rates.filter((rate) => rate.category === 'input') },
    { key: 'output', rates: rates.filter((rate) => rate.category === 'output') },
    { key: 'media', rates: rates.filter((rate) => rate.unit !== 'million_tokens') },
  ];
  return (
    <tr>
      <th scope="row" className="text-start align-middle">
        <PricingModelIdentity model={model} publicName={quote?.modelName} />
      </th>
      {rates.length > 0 ? (
        groups.map((group) => (
          <td key={group.key} className="text-center align-middle">
            {group.rates.length > 0 ? (
              <PriceCell name={model.name} rates={group.rates} summaries={quote?.summaries ?? []} />
            ) : (
              <span aria-hidden="true" className="text-muted-foreground">
                —
              </span>
            )}
            {showModalities && group.key !== 'media' && (
              <ModelCapabilities
                model={model}
                variant="inline"
                emptyBehavior="hidden"
                scope={group.key === 'input' ? 'input' : 'output'}
                className="mt-1 block text-xs whitespace-normal text-muted-foreground"
              />
            )}
          </td>
        ))
      ) : (
        <td colSpan={3} className="text-center align-middle whitespace-normal">
          {unavailable && <p className="text-xs text-text-tertiary">—</p>}
          <div className={cn('flex justify-center gap-4', unavailable && 'mt-2')}>
            {showModalities &&
              (['input', 'output'] as const).map((scope) => (
                <ModelCapabilities
                  key={scope}
                  model={model}
                  variant="inline"
                  scope={scope}
                  showLabel
                  emptyBehavior="hidden"
                  className="text-xs text-muted-foreground"
                />
              ))}
          </div>
        </td>
      )}
      <PricingModelFacts model={model} columns={columns} />
    </tr>
  );
}
