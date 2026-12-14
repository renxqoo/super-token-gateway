import { readFileSync } from 'node:fs';
import { showcaseModelViewFixture } from '../../models/testing';
import type { ImageCapabilities } from '../contract';

const bytes = readFileSync('src/modules/models/testing/showcase/reference.png');
export function showcasePreparationFixture() {
  const publication = showcaseModelViewFixture('imageEdit');
  const [item] = publication.showcase;
  const model = {
    id: publication.modelId,
    slug: publication.slug,
    name: publication.name,
    locale: 'en',
    documentId: publication.id,
    versionId: publication.revision,
  };
  const capabilities: ImageCapabilities = {
    kind: 'image',
    modelId: model.id,
    text: true,
    references: 3,
    minPrompt: 1,
    maxPrompt: 20000,
    specifications: [{ resolution: '2K', aspectRatios: ['16:9'] }],
  };
  return {
    item,
    model,
    capabilities,
    manifest: () => {
      const { assets, ...showcase } = item;
      return Response.json({
        modelId: model.id,
        modelDocumentId: model.documentId,
        modelVersionId: model.versionId,
        showcase,
        media: assets,
        capabilities,
        rates: [],
        availability: { state: 'ready', reason: null },
      });
    },
  };
}
export function showcaseReferenceResponse() {
  return new Response(bytes, {
    headers: { 'Content-Type': 'image/png', 'Content-Length': String(bytes.length) },
  });
}
