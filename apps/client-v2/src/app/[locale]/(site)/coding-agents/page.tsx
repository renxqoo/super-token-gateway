import { getPageInterface, RouteMessages } from '../../../../i18n/server';
import { pageMessages } from '../../../../i18n/page-messages';
import { ContentEmpty } from '../../../../components/content/content-empty';
import type { Metadata } from 'next';
import { CodingAgentsPage, type CodingModelRow } from '../../../../modules/ecosystem';
import { readAvailableContent } from '../../../../lib/content/server';
import { formatMicroUsd } from '../../../../lib/credits';
import {
  getPublicCatalogModelPricing,
  getPublishedModels,
} from '../../../../modules/models/server';
import { readPublicLocale } from '../published-pages';

export async function generateMetadata(): Promise<Metadata> {
  const locale = await readPublicLocale();
  const copy = pageMessages((await getPageInterface(locale)).messages, 'codingAgents');
  return copy
    ? { title: copy.title, description: copy.description }
    : { robots: { index: false, follow: false } };
}

function computeDiscountPercent(discounted?: boolean, discount?: number | null) {
  if (!discounted || typeof discount !== 'number' || discount <= 0) return null;
  return discount <= 1 ? discount * 100 : discount;
}

function formatSummaryUnit(unit: string) {
  if (unit === 'million_tokens') return '1M';
  return unit.replace(/_/g, ' ');
}

function trimUsd(raw: string) {
  return raw.replace(/(\.\d{2,}?)0+$/, '$1');
}

export default async function CodingAgentsRoute() {
  const locale = await readPublicLocale();
  const copy = pageMessages((await getPageInterface(locale)).messages, 'codingAgents');
  if (!copy) return <ContentEmpty page />;
  const publication = await readAvailableContent(
    getPublishedModels(locale, { category: 'text', limit: 6, sort: 'order' }),
  );
  const docs = publication?.docs ?? [];
  const pricing =
    docs.length > 0
      ? await getPublicCatalogModelPricing(
          docs.map((doc) => doc.modelId),
          undefined,
          locale,
        )
      : { status: 'unavailable' as const };
  const priceMap = new Map(
    pricing.status === 'available' ? pricing.models.map((item) => [item.modelId, item]) : [],
  );

  const codingModels: CodingModelRow[] = docs.map((doc) => {
    const p = priceMap.get(doc.modelId);
    const unavailable =
      pricing.status === 'unavailable' ||
      pricing.unavailableModelIds?.includes(doc.modelId) === true ||
      p?.pricingStatus === 'unavailable';
    const primary = unavailable ? undefined : p?.summaries[0];
    const unknown = unavailable ? copy.noService : copy.noQuote;
    const rateLabel = primary
      ? `${trimUsd(formatMicroUsd(primary.minimum, 'en-US'))} / ${formatSummaryUnit(primary.unit)}`
      : unknown;
    const discountRatio = computeDiscountPercent(primary?.discounted, primary?.discount);
    return {
      slug: doc.slug,
      name: doc.name,
      developer: doc.developer,
      modelId: doc.modelId,
      rateLabel,
      supportsChat: p?.supportsChat === true,
      standardRate: primary?.discounted === false,
      discountLabel: discountRatio ? `-${discountRatio.toFixed(1)}%` : null,
    };
  });

  return (
    <RouteMessages params={Promise.resolve({ locale })} scope="codingAgents">
      <CodingAgentsPage codingModels={codingModels} />
    </RouteMessages>
  );
}
