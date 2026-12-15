import type { ModelCatalogDetail } from '../model-catalog-contract';
import type { PublishedModel } from '../published-model-contract';

export function formatCompactNumber(value: number): string {
  if (value >= 1_000_000) {
    const m = value / 1_000_000;
    return `${Number.isInteger(m) ? m : Number(m.toFixed(2))}M`;
  }
  if (value >= 1_000) {
    const k = value / 1_000;
    return `${Number.isInteger(k) ? k : Number(k.toFixed(1))}K`;
  }
  return String(value);
}

export function formatTokenSlug(raw: string): string {
  return raw
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ');
}

export function formatModalityPair(input: readonly string[], output: readonly string[]): string {
  return `${input.map(formatTokenSlug).join(', ')} → ${output.map(formatTokenSlug).join(', ')}`;
}

export function findMaxCacheDiscount(catalog: ModelCatalogDetail | null): number | null {
  if (!catalog) return null;
  let best: number | null = null;
  for (const group of catalog.priceGroups) {
    for (const rate of group.rates) {
      if (rate.cache && rate.benchmark?.discount && rate.benchmark.discount > (best ?? 0)) {
        best = rate.benchmark.discount;
      }
    }
  }
  return best;
}

export function buildHeroSpecChips(model: PublishedModel): string[] {
  const chips: string[] = [];
  if (model.specifications.contextWindowTokens) {
    chips.push(`${formatCompactNumber(model.specifications.contextWindowTokens)} Context`);
  }
  if (model.specifications.maxOutputTokens) {
    chips.push(`${formatCompactNumber(model.specifications.maxOutputTokens)} Max Output`);
  }
  const resolution =
    model.modelKind === 'image'
      ? model.specifications.imageMaxResolution
      : model.specifications.videoMaxResolution;
  if (resolution) chips.push(resolution);
  const duration =
    model.modelKind === 'audio'
      ? model.specifications.audioMaxDurationSeconds
      : model.specifications.videoMaxDurationSeconds;
  if (duration) chips.push(`${duration}s`);
  if (model.inputModalities.length > 0 && model.outputModalities.length > 0) {
    chips.push(formatModalityPair(model.inputModalities, model.outputModalities));
  }
  for (const cap of model.capabilities) {
    if (chips.length >= 4) break;
    if (cap === 'prompt-caching') continue;
    chips.push(formatTokenSlug(cap));
  }
  return chips.slice(0, 4);
}
