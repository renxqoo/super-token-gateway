import type { PublicAsset, PublicLink, PublicPageTranslation, PublicSeo } from '../site';
import type { PublishedModelCard as PublicModelCard } from '../models';
import type { PublicRichText } from '../../components/content';
import type { PublishedBlogPostSummary } from '../blog';
import type { HomeMedium } from './home-showcase-contract';

interface Heading {
  title: string;
  description: string;
}
export const stepActions = [
  'createKey',
  'findModelId',
  'setBaseUrl',
  'sendRequest',
  'reviewUsage',
] as const;
interface Placement {
  hidden?: boolean;
  sortOrder?: number;
}
export interface HomeActions {
  primaryLink?: PublicLink;
  secondaryLink?: PublicLink;
}
interface ValueSection extends Placement {
  title: string;
  items: (Heading & { id: string; illustration?: PublicAsset })[];
}
export interface HomeProvider {
  id: string;
  title: string;
  summary: string | null;
  logo: PublicAsset | null;
}
export interface PublicHome {
  revision: string;
  contentUpdatedAt: string | null;
  locale: string;
  hero: Heading & {
    accent?: string;
    primaryLink: PublicLink;
    secondaryLink: PublicLink;
    background?: { url: string; video: boolean; poster?: string };
  };
  discovery: Heading & {
    hidden?: boolean;
    groups: { kind: HomeMedium; models: string[] }[];
    allModelsLink: PublicLink;
  };
  unifiedApi: ValueSection;
  benefits: ValueSection;
  providers?: Placement & {
    allModelsLink?: PublicLink;
    title: string;
    artwork?: PublicAsset;
    groups: (HomeActions & { developer: string; models: string[] })[];
  };
  walkthrough: Placement & {
    title: string;
    docsLabel: string;
    steps: {
      action: (typeof stepActions)[number];
      id: string;
      title: string;
      body: string;
      screenshot: PublicAsset;
      darkScreenshot?: PublicAsset;
      alt: string;
    }[];
  };
  apiExamples: Heading &
    Placement &
    HomeActions & { languageIntro: string; items: { kind: HomeMedium; model: string }[] };
  pricing: Heading & Placement & { pricingLink?: PublicLink; models: string[] };
  news: Heading & Placement & { moreLink?: PublicLink; articles: PublishedBlogPostSummary[] };
  faq: Placement & {
    title: string;
    items: { id: string; question: string; answer: PublicRichText }[];
  };
  explore?: Placement & {
    title: string;
    items: (Heading & { id: string; link: PublicLink })[];
  };
  closing: Heading & Placement & { primaryLink: PublicLink; secondaryLink: PublicLink };
  seo: PublicSeo;
  translations: PublicPageTranslation[];
}
export interface PublishedHomeContent {
  home: PublicHome | null;
  cards: PublicModelCard[];
  providers: HomeProvider[];
  modelTotal: number;
}
