import 'server-only';

import { Suspense, type ReactNode } from 'react';
import { formatMicroCreditsPlain, formatQuoteUsd } from '../../../lib/credits';
import { isRecord } from '../../../lib/validation';
import { ModelDetailRates } from '../../models';
import { getPublicModelPricing, isCatalogModelId } from '../../models/server';
import {
  BlogFeaturedModelCard,
  BlogPlatformQuickCard,
  type BlogFeaturedModelSummary,
} from '../blog-featured-model-card';
import type { BlogMessages } from '../messages';
import type { ArticleBlockContext, ArticleBlockDefinition } from './article-block-contract';

type CoreModelPricingItem = Extract<
  Awaited<ReturnType<typeof getPublicModelPricing>>,
  { status: 'available' }
>['models'][number];

const maxModelsPerBlock = 100;
const maxModelIdBytes = 200;

function formatMicroAsUsd(micro: string, locale: string): string {
  const plainCredits = formatMicroCreditsPlain(micro).replace(/\.?0+$/, '');
  return formatQuoteUsd(plainCredits || '0', locale);
}

function unitSuffix(unit: 'million_tokens' | 'image' | 'second', copy: BlogMessages): string {
  if (unit === 'million_tokens') return copy.unitPerMillionTokens;
  if (unit === 'image') return copy.unitPerImage;
  return copy.unitPerSecond;
}

function resolveFeaturedPricing(
  directory: CoreModelPricingItem['directoryPrice'],
  copy: BlogMessages,
  formattingLocale: string,
): { priceLabel?: string; referencePriceLabel?: string } {
  if (directory?.kind === 'single') {
    const usd = formatMicroAsUsd(directory.rate.priceMicro, formattingLocale);
    const referencePriceLabel = directory.rate.standardPriceMicro
      ? formatMicroAsUsd(directory.rate.standardPriceMicro, formattingLocale)
      : undefined;
    return { priceLabel: `${usd} ${unitSuffix(directory.rate.unit, copy)}`, referencePriceLabel };
  }
  if (directory?.kind === 'token') {
    const usd = formatMicroAsUsd(directory.input.priceMicro, formattingLocale);
    const referencePriceLabel = directory.input.standardPriceMicro
      ? formatMicroAsUsd(directory.input.standardPriceMicro, formattingLocale)
      : undefined;
    return { priceLabel: `${usd} ${copy.unitPerMillionTokens}`, referencePriceLabel };
  }
  if (directory?.kind === 'details' && directory.minimum) {
    const usd = formatQuoteUsd(directory.minimum.priceCredits, formattingLocale);
    const unit = directory.minimum.unit === 'second' ? copy.unitPerSecond : '';
    return { priceLabel: unit ? `${usd} ${unit}` : usd };
  }
  return {};
}

function buildFeaturedModelSummary(
  model: CoreModelPricingItem,
  copy: BlogMessages,
  formattingLocale: string,
): BlogFeaturedModelSummary {
  const displayName = model.displayName ?? model.modelName;
  const discount = model.directoryPrice?.discount ?? null;
  const { priceLabel, referencePriceLabel } = resolveFeaturedPricing(
    model.directoryPrice,
    copy,
    formattingLocale,
  );
  const discountLabel =
    typeof discount === 'number' && discount > 0
      ? `-${new Intl.NumberFormat(formattingLocale, { style: 'percent', maximumFractionDigits: 1 }).format(discount)}`
      : undefined;

  return {
    modelId: model.modelId,
    displayName,
    priceLabel,
    referencePriceLabel,
    discountLabel,
  };
}

export function renderModelPriceEntries(
  blocks: readonly { index: number; payload: { modelIds: readonly string[] } }[],
  { locale, formattingLocale, copy }: ArticleBlockContext,
): { slots: Record<number, ReactNode>; sidebarCard?: ReactNode } {
  const ids = [...new Set(blocks.flatMap(({ payload }) => payload.modelIds))];
  const pricing = readModelPrices(ids, locale);
  const [firstId] = ids;
  const slots = Object.fromEntries(
    blocks.map(({ index, payload }) => [
      index,
      <Suspense
        key={index}
        fallback={
          <p role="status" className="my-6 text-sm text-muted-foreground">
            {copy.modelPricingLoading}
          </p>
        }
      >
        <ArticleModelPriceList
          ids={payload.modelIds}
          pricing={pricing}
          copy={copy}
          formattingLocale={formattingLocale}
        />
      </Suspense>,
    ]),
  );

  const sidebarCard = firstId ? (
    <Suspense fallback={<BlogPlatformQuickCard />}>
      <ArticleFeaturedModelSidebar
        modelId={firstId}
        pricing={pricing}
        copy={copy}
        formattingLocale={formattingLocale}
      />
    </Suspense>
  ) : undefined;

  return { slots, sidebarCard };
}

export const modelPriceBlock: ArticleBlockDefinition<'article-block-model-price'> = {
  version: '2',
  parse(payload) {
    if (!isRecord(payload) || Object.keys(payload).length !== 1) return null;
    const { modelIds } = payload;
    if (!Array.isArray(modelIds) || modelIds.length === 0 || modelIds.length > maxModelsPerBlock)
      return null;
    const encoder = new TextEncoder();
    if (
      !modelIds.every(
        (id) =>
          isCatalogModelId(id) &&
          !/[\u0080-\u009f]/u.test(id) &&
          encoder.encode(id).length <= maxModelIdBytes,
      )
    )
      return null;
    if (new Set(modelIds).size !== modelIds.length) return null;
    return { modelIds };
  },
  render(blocks, context) {
    return renderModelPriceEntries(blocks, context).slots;
  },
};

async function readModelPrices(ids: readonly string[], locale: string) {
  const result = await getPublicModelPricing(ids, { locale, includePriceGroups: true });
  return result.status === 'available'
    ? {
        prices: new Map(result.models.map((model) => [model.modelId, model])),
        unavailableIds: new Set(result.unavailableModelIds),
      }
    : null;
}

async function ArticleFeaturedModelSidebar({
  modelId,
  pricing,
  copy,
  formattingLocale,
}: {
  modelId: string;
  pricing: ReturnType<typeof readModelPrices>;
  copy: BlogMessages;
  formattingLocale: string;
}) {
  const data = await pricing;
  const price = data?.prices.get(modelId);
  if (!price || !price.available || price.pricingStatus === 'unavailable') {
    return <BlogPlatformQuickCard />;
  }
  return <BlogFeaturedModelCard model={buildFeaturedModelSummary(price, copy, formattingLocale)} />;
}

async function ArticleModelPriceList({
  ids,
  pricing,
  copy,
  formattingLocale,
}: {
  ids: readonly string[];
  pricing: ReturnType<typeof readModelPrices>;
  copy: BlogMessages;
  formattingLocale: string;
}) {
  const data = await pricing;
  return (
    <ul aria-label={copy.modelPricingTitle} className="my-8 space-y-7 whitespace-normal">
      {ids.map((id) => {
        const price = data?.prices.get(id);
        const name = price?.displayName ?? id;
        const unavailable =
          !data ||
          data.unavailableIds.has(id) ||
          (price?.available && price.pricingStatus === 'unavailable');
        const status = unavailable ? copy.modelPricingUnavailable : copy.modelPricingMissing;
        return (
          <li key={id} className="min-w-0 space-y-3">
            <h2 className="font-heading text-lg leading-6 font-bold text-foreground sm:text-xl">
              <bdi>{name}</bdi>
            </h2>
            {price?.priceGroups?.length ? (
              <div className="overflow-hidden">
                <ModelDetailRates
                  modelName={name}
                  groups={price.priceGroups}
                  missingPrice={status}
                  formattingLocale={formattingLocale}
                />
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">{status}</p>
            )}
          </li>
        );
      })}
    </ul>
  );
}
