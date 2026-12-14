import type { PublicAsset, PublicPageTranslation, PublicSeo } from '../site';
import type { BlogBody } from './article-blocks/article-block-contract';

export interface PublishedBlogTag {
  id: string;
  title: string;
}

export interface PublishedBlogTagFacet extends PublishedBlogTag {
  count: number;
}

export interface PublishedBlogPostSummary {
  id: string;
  versionId: string;
  slug: string;
  title: string;
  summary: string;
  tags: PublishedBlogTag[];
  cover: PublicAsset | null;
  publishedAt: string;
  updatedAt: string;
  readingTimeMinutes: number;
}

export interface PublishedBlogTranslation extends PublicPageTranslation {
  slug: string;
}

export interface PublishedBlogPost extends PublishedBlogPostSummary {
  body: BlogBody;
  seo: PublicSeo;
  translations: PublishedBlogTranslation[];
}

export interface PublishedBlogPagination {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface PublishedBlogCatalog {
  posts: PublishedBlogPostSummary[];
  pagination: PublishedBlogPagination;
  facets: { tags: PublishedBlogTagFacet[] };
}

export interface PublishedBlogDetail {
  post: PublishedBlogPost;
  related: PublishedBlogPostSummary[];
}

export interface PublishedBlogQuery {
  tag?: string;
  q?: string;
  page: number;
  pageSize: number;
}

export interface BlogHeading {
  id: string;
  title: string;
  level: 2 | 3;
}

export interface BlogToc {
  headings: BlogHeading[];
  headingIds: Record<string, string>;
}
