export type ModelLocale = string;
export type ModelCategory = 'image' | 'video' | 'text' | 'audio' | 'multimodal';
export type ModelServiceStatus = 'reference' | 'coming-soon' | 'available' | 'deprecated';
export type PriceKind = 'unconfirmed' | 'reference' | 'own-confirmed';
export const PRICING_UNIT_CODES = [
  'input-token',
  'output-token',
  'cached-input-token',
  'image',
  'video-second',
  'audio-second',
  'minute',
  'request',
  'character',
] as const;
export type PricingUnitCode = (typeof PRICING_UNIT_CODES)[number];
export type PlaygroundValue =
  | string
  | number
  | boolean
  | PlaygroundJsonValue[]
  | { [key: string]: PlaygroundJsonValue };
export type PlaygroundJsonValue = PlaygroundValue | null;
export type PlaygroundFieldType =
  | 'textarea'
  | 'text'
  | 'select'
  | 'number'
  | 'boolean'
  | 'url'
  | 'array'
  | 'object';
export interface ContentItem {
  title: string;
  body: string;
}
export interface PublicSource {
  label: string;
  url: string;
  checkedAt: string;
}
export type PlaygroundPrimitive = string | number | boolean;
export interface VariantInputConstraint {
  field: string;
  required?: boolean;
  allowedValues?: PlaygroundPrimitive[];
  min?: number;
  max?: number;
}
export interface ModelVariant {
  key: string;
  label: string;
  modelId: string;
  description: string;
  inputConstraints?: VariantInputConstraint[];
}
export interface ModelExample {
  key: string;
  variantKey?: string;
  title: string;
  description: string;
  prompt: string;
  mediaType: 'image' | 'video' | 'audio' | 'text' | 'none';
  mediaUrl?: string;
  posterUrl?: string;
  alt?: string;
  outputText?: string;
  provenance?: {
    kind: 'illustration' | 'model-output';
    sourceLabel: string;
    sourceUrl?: string;
    createdAt?: string;
  };
  settings: Record<string, PlaygroundValue>;
}
export interface PricingRow {
  label: string;
  sourceLabel?: string;
  sourceUrl?: string;
  observedAt?: string;
  variantKey?: string;
  amount: number;
  listAmount?: number;
  currency: string;
  unitCode: PricingUnitCode;
  unit: string;
  unitQuantity: number;
  conditions: string;
}
export interface ModelPricing {
  kind: PriceKind;
  discountPercent?: number;
  note: string;
  rows: PricingRow[];
  sourceLabel?: string;
  sourceUrl?: string;
  observedAt?: string;
}
export interface PlaygroundField {
  name: string;
  label: string;
  type: PlaygroundFieldType;
  required: boolean;
  placeholder?: string;
  description?: string;
  defaultValue?: PlaygroundValue;
  options?: { label: string; value: string }[];
  min?: number;
  max?: number;
  step?: number;
}
export interface ModelPlayground {
  profileId: string;
  taskLabel: string;
  fields: PlaygroundField[];
  defaultExampleKey?: string;
}
export interface ModelPageContent {
  schemaVersion: 1;
  id: string;
  translationKey: string;
  slug: string;
  locale: ModelLocale;
  modelName: string;
  modelId: string;
  developer: string;
  category: ModelCategory;
  serviceStatus: ModelServiceStatus;
  statusNote: string;
  hero: { title: string; summary: string; badges: { label: string }[] };
  overview: { title: string; body: string };
  highlights: ContentItem[];
  useCases: ContentItem[];
  limitations: ContentItem[];
  specifications: { label: string; value: string }[];
  variants: ModelVariant[];
  defaultVariantKey: string;
  examples: ModelExample[];
  pricing: ModelPricing;
  playground: ModelPlayground;
  integration: { title: string; body: string; docsUrl?: string; steps: ContentItem[] };
  faq: { question: string; answer: string }[];
  relatedModels: { slug: string; label: string; description: string }[];
  publicSources: PublicSource[];
  seo: { title: string; description: string; noindex: boolean; imageUrl?: string };
  publishedTranslations: { locale: ModelLocale; slug: string }[];
  updatedAt: string;
}
