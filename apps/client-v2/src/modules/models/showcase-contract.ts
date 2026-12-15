import type {
  PublicModelShowcase,
  PublicShowcaseRecipe,
} from '../../lib/content/model-contracts.generated';
import type { ModelExample } from '../model-content';

export interface ShowcaseMedia {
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
export type ShowcaseRecipe = PublicShowcaseRecipe;
export type ShowcaseReference = ShowcaseRecipe['references'][number];
export interface ModelShowcase extends Omit<PublicModelShowcase, 'previewContext' | 'provenance'> {
  previewContext: { prompt: string | null; settings: ModelExample['settings'] | null } | null;
  provenance: ModelExample['provenance'];
  assets: Record<string, ShowcaseMedia>;
}
export function showcaseExample(item: ModelShowcase): ModelExample {
  return {
    key: `showcase-${item.key}`,
    title: item.title,
    description: item.description,
    mediaType: item.mediaType,
    mediaUrl: item.media ? item.assets[item.media]?.url : undefined,
    posterUrl: item.poster ? item.assets[item.poster]?.url : undefined,
    alt: item.alt,
    outputText: item.outputText ?? undefined,
    prompt: item.recipe?.prompt ?? item.previewContext?.prompt ?? '',
    settings: item.recipe?.settings ?? item.previewContext?.settings ?? {},
    provenance: item.provenance,
  };
}
