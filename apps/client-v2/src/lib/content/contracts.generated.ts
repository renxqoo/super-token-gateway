export const publicContentContract = 'oneaster-public.v3' as const;

export type PublicJson = string | number | boolean | null | PublicJson[] | PublicObject;
export interface PublicObject {
  [key: string]: PublicJson;
}

export interface PublicEnvelope<T> {
  contractVersion: typeof publicContentContract;
  locale: string;
  revision: string;
  data: T;
}

export interface PublicLanguage {
  code: string;
  label: string;
  shortLabel: string;
  htmlLang: string;
  direction: 'ltr' | 'rtl';
}

export interface PublicLanguages {
  defaultLocale: string;
  locales: PublicLanguage[];
}

export interface PublicMedia {
  bindingId: string;
  mediaDocumentId: string;
  url: string;
  urlExpiresAt?: string;
  mimeType: string;
  bytes: number;
  digest: string;
  width: number | null;
  height: number | null;
  alt: string;
}

export interface PublicRecord {
  id: string;
  versionId: string;
  publishedAt: string;
  updatedAt: string;
  data: PublicObject;
  media: Record<string, PublicMedia>;
  relations: Record<string, PublicRelation>;
  seo: PublicSeo;
  translations: PublicTranslation[];
}

export interface PublicRelation {
  id: string;
  collection: string;
  title: string;
  url: string;
}

export interface PublicDeveloper {
  id: string;
  title: string;
  website: string | null;
  summary: string | null;
  logo: PublicMedia | null;
}

export interface PublicModelTag {
  id: string;
  key: string;
  name: string;
  description: string | null;
}

export interface PublicCapabilities {
  inputs: string[];
  outputs: string[];
  tasks: string[];
  features: string[];
}

export interface PublicModelCard {
  id: string;
  versionId: string;
  modelId: string;
  slug: string;
  title: string;
  summary: string;
  category: { id: string; key: string; name: string };
  modelKind: 'text' | 'image' | 'video' | 'embedding' | 'audio';
  contentLocales: string[];
  developer: PublicDeveloper | null;
  family: string | null;
  tags: PublicModelTag[];
  version: string | null;
  versionKind: 'rolling' | 'snapshot' | null;
  releaseDate: string | null;
  officialUrl: string | null;
  technicalCapabilities: PublicCapabilities;
  specifications: PublicModelSpecifications;
  preview: { image: PublicMedia; playback: PublicMedia | null; alt: string; source: string } | null;
  updatedAt: string;
  cover: PublicMedia | null;
  logo: PublicMedia | null;
}
export interface PublicModel extends PublicModelCard {
  presentation: {
    sortOrder: number;
    comparisonRows?: {
      label: string;
      currentValue: string;
      alternatives: { documentId: string; value: string }[];
    }[];
  };
  requestExamples: PublicRequestExample[];
  integrationGuide: PublicModelContent['overview'];
  specificationRows: { label: string; value: string }[];
  parameterReference: PublicParameterReference | null;
  content: PublicModelContent;
  showcase: PublicModelShowcase[];
  media: Record<string, PublicMedia>;
  relations: Record<string, PublicRelation>;
  seo: PublicSeo & { primaryKeywords?: string[]; relatedKeywords?: string[] };
  translations: PublicTranslation[];
  updatedAt: string;
}

export interface PublicSeo {
  title: string;
  description: string;
  canonicalPath: string;
  allowIndex: boolean;
  image: PublicMedia | null;
}

export interface PublicTranslation {
  locale: string;
  slug: string;
  canonicalPath: string;
  updatedAt: string;
  allowIndex: boolean;
}

export interface PublicFacet {
  value: string;
  label: string;
  count: number;
}

export interface PublicCategoryFacet extends PublicFacet {
  showInFilters: boolean;
}

export interface PublicModelFacets {
  categories: PublicCategoryFacet[];
  developers: PublicFacet[];
  tasks: PublicFacet[];
  inputs: PublicFacet[];
  outputs: PublicFacet[];
  capabilities: PublicFacet[];
}

export interface PublicModelCatalog {
  models: PublicModelCard[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  facets: PublicModelFacets;
}

export interface PublicModelDetail {
  model: PublicModel;
  related: (PublicModelCard & { reason: string })[];
  variants: PublicModelCard[];
  comparisons: PublicModelCard[];
  comparisonDimensions: string[];
}

export interface PublicAgreementRichText {
  version: 1;
  children: PublicObject[];
}

export interface PublicAgreement {
  id: string;
  versionId: string;
  slug: string;
  title: string;
  lastUpdated: string;
  contentLocales: string[];
  content: PublicAgreementRichText;
  seo: PublicSeo;
  translations: PublicTranslation[];
  updatedAt: string;
}

export interface PublicAgreementDetail {
  agreement: PublicAgreement;
}

export interface PublicAgreementLink {
  slug: string;
  title: string;
  locale: string;
  canonicalPath: string;
}

export interface PublicBlogRichText {
  version: 1;
  children: PublicObject[];
}

export interface PublicBlogTag {
  id: string;
  title: string;
}

export interface PublicBlogTagFacet extends PublicBlogTag {
  count: number;
}

export interface PublicBlogPostSummary {
  id: string;
  versionId: string;
  slug: string;
  title: string;
  summary: string;
  tags: PublicBlogTag[];
  cover: PublicMedia | null;
  publishedAt: string;
  updatedAt: string;
  readingTimeMinutes: number;
}

export interface PublicBlogPost extends PublicBlogPostSummary {
  body: PublicBlogRichText;
  media: Record<string, PublicMedia>;
  relations: Record<string, PublicRelation>;
  seo: PublicSeo;
  translations: PublicTranslation[];
}

export interface PublicBlogCatalog {
  posts: PublicBlogPostSummary[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  facets: { tags: PublicBlogTagFacet[] };
}

export interface PublicBlogDetail {
  post: PublicBlogPost;
  related: PublicBlogPostSummary[];
}

export type PublicLink =
  | { kind: 'internal'; label: string; path: string; anchor?: string }
  | { kind: 'external'; label: string; url: string }
  | { kind: 'action'; label: string; action: 'console'; section?: 'overview' | 'keys' | 'usage' };

export interface PublicNavigationItem {
  id: string;
  link: PublicLink;
  target: '_self' | '_blank';
}
export interface PublicNavigationMenu {
  id: string;
  key: string;
  versionId: string;
  updatedAt: string;
  items: PublicNavigationItem[];
}

export interface PublicInterface {
  navigationMenus: { 'site-header': PublicNavigationMenu | null };
  legalLinks: PublicAgreementLink[];
  languages: PublicLanguages;
  messages: PublicObject;
  site: PublicRecord | null;
  initialized: boolean;
}

export interface PublicAboutPage {
  about: PublicRecord | null;
}

export interface PublicHomePage {
  home: PublicRecord | null;
  cards: PublicModelCard[];
  providers: PublicDeveloper[];
  modelTotal: number;
}

export interface PublicAnnouncements {
  announcements: PublicAnnouncement[];
  nextChangeAt: string | null;
}

export interface PublicAnnouncement {
  id: string;
  versionId: string;
  updatedAt: string;
  message: string;
  icon: 'none' | 'megaphone' | 'gift' | 'sparkles' | 'info';
  theme: 'brand' | 'dark' | 'light';
  link: PublicObject | null;
  endsAt: string | null;
}

export interface PublicModelGuide {
  id: string;
  slug: string;
  title: string;
  summary: string;
  modelId: string;
  category: PublicModel['category'];
  modelKind: PublicModel['modelKind'];
}

export interface PublicSitemapItem {
  locale: string;
  canonicalPath: string;
  updatedAt: string;
  translations: PublicTranslation[];
}

export type PublicIndexItem = PublicModelGuide | PublicSitemapItem;

export type PublicExportFrame =
  | {
      type: 'start';
      contractVersion: typeof publicContentContract;
      kind: string;
      locale: string;
      id: string;
    }
  | { type: 'item'; sequence: number; data: PublicIndexItem }
  | { type: 'end'; count: number; digest: string }
  | { type: 'error'; code: string };

export interface PublicPreviewTicket {
  ticketId: string;
  expiresAt: string;
  url: string;
}
export interface PublicIntegrationExamples {
  modelId: string;
  exampleId: string;
  profileKey: string;
  recipeKey: string;
  flowKey: string;
  examples: { key: string; language: string; code: string; requirements: string[] }[];
  agentInstructions: string;
  documentationUrl: string | null;
}
import type {
  PublicModelSpecifications,
  PublicModelContent,
  PublicRequestExample,
  PublicParameterReference,
  PublicModelShowcase,
} from './model-contracts.generated.ts';
