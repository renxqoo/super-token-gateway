import type { PublishedModelKind } from './published-model-contract';
export interface PublishedModelIndexEntry {
  id: string;
  slug: string;
  name: string;
  summary: string;
  modelId: string;
  category: { id: string; key: string; name: string };
  modelKind: PublishedModelKind;
}

export type PublishedModelIndex =
  | { status: 'available'; models: PublishedModelIndexEntry[] }
  | { status: 'unavailable'; models: [] };
