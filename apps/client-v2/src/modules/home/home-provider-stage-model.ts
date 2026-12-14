import type { HomeCatalogModel } from './home-catalog-contract';

import type { HomeActions } from './published-home-contract';
export interface ProviderGroup extends HomeActions {
  id: string;
  provider: string;
  summary: string | null;
  models: HomeCatalogModel[];
}

export type StageSlot = 'active' | 'prev' | 'next' | 'far-prev' | 'far-next' | 'hidden';

export function resolveStageSlot(index: number, activeIndex: number, total: number): StageSlot {
  const diff = (index - activeIndex + total) % total;
  if (diff === 0) return 'active';
  if (diff === 1) return 'next';
  if (total >= 3 && diff === total - 1) return 'prev';
  if (total >= 5 && diff === 2) return 'far-next';
  if (total >= 5 && diff === total - 2) return 'far-prev';
  return 'hidden';
}
