import type { ModelShowcase } from '../models';

export const hubKinds = ['image', 'video', 'audio'] as const;
export type HubKind = (typeof hubKinds)[number];

export interface HubWork {
  id: string;
  kind: HubKind;
  slug: string;
  model: string;
  topics: { key: string; name: string }[];
  badge?: string;
  title: string;
  description: string;
  prompt: string;
  resolution?: string;
  url: string;
  poster?: string;
  width?: number;
  height?: number;
  alt: string;
  remix: boolean;
  source: ModelShowcase['provenance'];
  price?: {
    unit: 'image' | 'second';
    credits: string;
    discount: number | null;
    minimum: boolean;
  };
}

export interface CreativeHubData {
  works: HubWork[];
  unavailable: boolean;
}

export interface HubFilters {
  kind: HubKind | 'all';
  topic: string;
  search: string;
}

export function filterHubWorks(works: HubWork[], filters: HubFilters, locale: string) {
  const query = filters.search.trim().toLocaleLowerCase(locale);
  return works.filter(
    (work) =>
      (filters.kind === 'all' || filters.kind === work.kind) &&
      (!filters.topic || work.topics.some(({ key }) => key === filters.topic)) &&
      (!query ||
        [work.title, work.model, work.prompt, work.resolution].some((value) =>
          value?.toLocaleLowerCase(locale).includes(query),
        )),
  );
}
