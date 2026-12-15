export type {
  PublicLink,
  PublicNavigationItem,
  PublicNavigationMenu,
} from '../../lib/content/contracts.generated';
import type { PublicLink } from '../../lib/content/contracts.generated';

export interface PublicAsset {
  url: string;
  width: number | null;
  height: number | null;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/avif' | 'image/gif';
  alt: string;
  decorative: boolean;
}

export interface PublicSeo {
  image?: PublicAsset | null;
  title: string;
  description: string;
  canonicalPath: string;
  allowIndex: boolean;
}

export interface PublicPageTranslation {
  locale: string;
  canonicalPath: string;
  contentUpdatedAt: string | null;
  allowIndex: boolean;
}

export interface PublicSocialLink {
  id: string;
  label: string;
  url: string;
  icon: PublicAsset | null;
}

export interface PublicSite {
  revision: string;
  contentUpdatedAt: string | null;
  version: 'site-content.v1';
  locale: string;
  brand: { name: string; tagline: string; logo: PublicAsset | null };
  title: string;
  description: string;
  apiBaseUrl: string | null;
  header: {
    consoleLink: PublicLink;
    docsUrl?: string;
    quickMenu?: {
      shortcuts: {
        id: string;
        icon: 'sparkles' | 'terminal' | 'tags';
        link: PublicLink;
        description?: string;
      }[];
    };
  };
  footer: {
    socialLinks: PublicSocialLink[];
    groups: { id: string; title: string; links: PublicLink[] }[];
    copyright: string;
    disclaimer: string | null;
  };
  ui: Record<
    | 'homeLabel'
    | 'skip'
    | 'language'
    | 'openNavigation'
    | 'closeNavigation'
    | 'mainNavigationLabel'
    | 'mobileNavigationLabel'
    | 'account'
    | 'register'
    | 'statusPreview'
    | 'backToTop',
    string
  >;
  seo: PublicSeo;
  translations: PublicPageTranslation[];
}

export function findAboutLink(site: PublicSite) {
  return site.footer.groups
    .flatMap((group) => group.links)
    .find((link) => link.kind === 'internal' && link.path === '/about');
}
