import type {
  AnimationTarget,
  AudioCapabilities,
  chatSettings,
  PlaygroundModel,
  PlaygroundExample,
  PlaygroundRate,
  VisualCapabilities,
} from '../playground';

export type CreationKind = 'image' | 'video' | 'audio' | 'text';
export type StudioRoute = '/create' | '/studio';
export interface CreationModel {
  slug: string;
  name: string;
  summary: string;
  logo: string | null;
  developer?: string;
  apiHref?: string;
  price?: { micro: string; unit: PlaygroundRate['unit']; discount: number | null };
  badges: { kind: 'new' | 'hot'; label: string }[];
}
export interface CreationQuery {
  model?: string;
  kind?: CreationKind;
  page: number;
}
export interface CreationData {
  kind: CreationKind;
  query: CreationQuery;
  route?: StudioRoute;
  totalModels?: number;
  audio?: {
    model: PlaygroundModel;
    voices: readonly { label: string; value: string }[];
    capabilities?: AudioCapabilities;
    examples: readonly PlaygroundExample[];
  };
  chat?: { model: PlaygroundModel; settings: ReturnType<typeof chatSettings> };
  models: CreationModel[];
  selectedModel: CreationModel | null;
  page: number;
  hasNextPage: boolean;
  hasPrevPage: boolean;
  studio?: {
    animation?: AnimationTarget;
    model: PlaygroundModel;
    capabilities?: VisualCapabilities;
    rates?: readonly PlaygroundRate[];
    examples: readonly PlaygroundExample[];
  };
}

export function creationHref(query: Partial<CreationQuery>, route: StudioRoute = '/create') {
  const values = new URLSearchParams();
  if (query.model) values.set('model', query.model);
  if (query.kind) values.set('kind', query.kind);
  if (query.page && query.page > 1) values.set('page', String(query.page));
  return `${route}${values.size > 0 ? `?${values}` : ''}`;
}
