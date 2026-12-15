export interface CatalogModelPreview {
  mediaType: 'image' | 'video' | 'audio';
  url: string;
  alt: string;
  posterUrl?: string;
  sourceLabel?: string;
  sourceUrl?: string;
}

export type CatalogModelPreviews = Record<string, CatalogModelPreview | null>;
