import type { ModelPricingModel, PublicModelPricing } from './public-model-pricing-contract';
import type { PublishedModelCard } from './published-model-contract';

type PricingContentModel = Pick<PublishedModelCard, 'id' | 'modelId' | 'name' | 'developer'> &
  Partial<
    Pick<
      PublishedModelCard,
      | 'slug'
      | 'logo'
      | 'developerLogo'
      | 'capabilities'
      | 'specifications'
      | 'tasks'
      | 'inputModalities'
      | 'outputModalities'
    >
  >;

export function createModelPricingModels(
  cms: readonly PricingContentModel[] | null,
  pricing: PublicModelPricing,
  aliases: PublicModelPricing,
): ModelPricingModel[] | null {
  if (pricing.status === 'unavailable') return null;
  const byId = new Map((cms ?? []).map((model) => [model.modelId, model]));
  if (aliases.status === 'available')
    for (const alias of aliases.models) {
      const model = byId.get(alias.modelId);
      if (model) byId.set(alias.modelName, model);
    }
  return pricing.models.map((quote) => {
    const model = byId.get(quote.modelName);
    return {
      id: quote.modelName,
      modelId: quote.modelId,
      name: model?.name ?? quote.displayName ?? quote.modelName,
      developer: model?.developer ?? '',
      ...pricingContentFacts(model),
    };
  });
}

function pricingContentFacts(model: PricingContentModel | undefined) {
  const {
    slug,
    logo,
    developerLogo,
    capabilities,
    tasks,
    inputModalities,
    outputModalities,
    specifications,
  } = model ?? {};
  return {
    ...(slug ? { slug } : {}),
    ...(logo ? { logo } : {}),
    ...(developerLogo ? { developerLogo } : {}),
    ...(capabilities ? { capabilities } : {}),
    ...(tasks ? { tasks } : {}),
    ...(inputModalities ? { inputModalities } : {}),
    ...(outputModalities ? { outputModalities } : {}),
    ...(specifications?.contextWindowTokens != null
      ? { contextWindowTokens: specifications.contextWindowTokens }
      : {}),
  };
}
