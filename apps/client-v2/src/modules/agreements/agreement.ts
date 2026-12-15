import type { PublicRichText } from '../../components/content';
import type { PublicPageTranslation, PublicSeo } from '../site';

export interface Agreement {
  id: string;
  versionId: string;
  slug: string;
  title: string;
  lastUpdated: string;
  contentLocales: string[];
  content: PublicRichText;
  seo: PublicSeo;
  translations: PublicPageTranslation[];
  updatedAt: string;
}
