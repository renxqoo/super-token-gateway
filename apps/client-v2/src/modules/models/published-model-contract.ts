import type { RequestExample } from './integration/integration-contract';
import type { PublicModel } from '../../lib/content/contracts.generated';
import type { ModelShowcase } from './showcase-contract';
import type { PublicRichText } from '../../components/content';
import type { ModelPageContent } from '../model-content';

export const PUBLISHED_MODEL_TASKS = [
  'chat',
  'reasoning',
  'coding',
  'image-generation',
  'image-editing',
  'video-generation',
  'speech-recognition',
  'speech-generation',
  'music-generation',
  'embedding',
  'reranking',
] as const;
export const PUBLISHED_MODEL_MODALITIES = ['text', 'image', 'audio', 'video'] as const;
export const PUBLISHED_MODEL_CAPABILITIES = [
  'streaming',
  'tool-use',
  'structured-output',
  'prompt-caching',
  'local-deployment',
] as const;

export interface PublishedModelAsset {
  url: string;
  alt: string;
  width: number | null;
  height: number | null;
}

export const PUBLISHED_MODEL_KINDS = ['text', 'image', 'video', 'embedding', 'audio'] as const;
export type PublishedModelKind = (typeof PUBLISHED_MODEL_KINDS)[number];
export const modelCategoryKeyPattern = /^(?!all$)[a-z0-9]+(?:-[a-z0-9]+)*$/;

export interface PublishedModelCard {
  category: { id: string; key: string; name: string };
  modelKind: PublishedModelKind;
  developerId: string | null;
  preview: {
    image: PublishedModelAsset;
    playback: PublishedModelAsset | null;
    alt: string;
    source: string;
  } | null;
  id: string;
  modelId: string;
  slug: string;
  name: string;
  developer: string;
  tags: { id: string; key: string; name: string; description: string | null }[];
  summary: string;
  tasks: string[];
  inputModalities: string[];
  outputModalities: string[];
  capabilities: string[];
  specifications: {
    imageMaxResolution?: string;
    maxImagesPerRequest: number | null;
    videoMaxResolution: string | null;
    videoMaxDurationSeconds: number | null;
    dimensions: number | null;
    maxInputTokens: number | null;
    sampleRateHz: number | null;
    audioMaxDurationSeconds: number | null;
    languages: string[];
    contextWindowTokens: number | null;
    maxOutputTokens: number | null;
    parameterCountBillions: number | null;
    licenseName: string | null;
    licenseUrl: string | null;
  };
  logo: PublishedModelAsset | null;
  cover: PublishedModelAsset | null;
  developerLogo: PublishedModelAsset | null;
  contentUpdatedAt: string;
  revision: string;
}

export interface PublishedModelTranslation {
  locale: string;
  slug: string;
  canonicalPath: string;
  contentUpdatedAt: string;
  allowIndex: boolean;
}

export interface PublishedModelSource {
  id: string;
  title: string;
  url: string | null;
  kind: string | null;
  accessedAt: string | null;
  supports: string[];
}

export interface PublishedModel extends PublishedModelCard {
  documentation: ModelPageContent | null;
  showcase: ModelShowcase[];
  family: string | null;
  version: string | null;
  versionKind: 'rolling' | 'snapshot' | null;
  releaseDate: string | null;
  officialUrl: string | null;
  richTextVersion: 'cms-rich-text.v1';
  overview: PublicRichText | null;
  strengths: PublicRichText | null;
  limitations: PublicRichText | null;
  requestExamples: RequestExample[];
  integrationGuide: PublicRichText | null;
  specificationRows: PublicModel['specificationRows'];
  heroIntro: string | null;
  playgroundIntro: string | null;
  documentationUrl: string | null;
  closingTitle: string | null;
  closingText: string | null;
  primaryCta: { label: string; url: string | null } | null;
  secondaryCta: { label: string; url: string | null } | null;
  comparisonRows: NonNullable<PublicModel['presentation']['comparisonRows']>;
  highlights: {
    title: string;
    description: string;
    sourceId: string | null;
    showcaseId: string | null;
  }[];
  benchmarks: PublicRichText | null;
  useCases: {
    title: string;
    audience: string;
    task: string;
    input: string;
    result: string;
    showcaseId: string | null;
  }[];
  pricingNotes: { body: string; sourceId: string }[];
  platformBenefits: { id: string | null; title: string; description: string | null }[];
  selectionAdvice: PublicRichText | null;
  faq: { question: string; answer: string; sourceUrl: string | null }[];
  sources: { facts: PublishedModelSource[]; translation: PublishedModelSource[] };
  seo: {
    primaryKeywords: string[];
    relatedKeywords: string[];
    title: string;
    description: string;
    allowIndex: boolean;
    canonicalPath: string;
    image?: PublishedModelAsset | null;
  };
  translations: PublishedModelTranslation[];
}

export interface PublishedContentPage<T> {
  docs: T[];
  page: number;
  limit: number;
  totalDocs: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPrevPage: boolean;
}

export interface PublishedCategoryFacet {
  value: string;
  label?: string;
  count: number;
  showInFilters?: boolean;
}

export interface PublishedModelFacets {
  locale: string;
  categories: PublishedCategoryFacet[];
  developers: { value: string; label?: string; count: number }[];
  tasks: { value: string; label?: string; count: number }[];
  inputModalities: { value: string; label?: string; count: number }[];
  outputModalities: { value: string; label?: string; count: number }[];
  capabilities: { value: string; label?: string; count: number }[];
}

export interface PublishedModelsQuery {
  category?: string;
  availableOnly?: boolean;
  budget?: 'under1' | '1to10' | 'from10';
  search?: string;
  developer?: string;
  ids?: string[];
  page?: number;
  limit?: number;
  sort?: 'order' | 'name' | 'updated';
  task?: string;
  input?: string;
  output?: string;
  capability?: string;
}
