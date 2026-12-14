import type { PublishedModelCard } from './published-model-contract';

export interface ModelFooterGroup {
  category: PublishedModelCard['category']['key'];
  label: string;
  models: Pick<PublishedModelCard, 'slug' | 'name'>[];
}
