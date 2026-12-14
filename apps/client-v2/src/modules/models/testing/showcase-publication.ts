import { parsePublishedModel } from '../service/cms/parse-published-model.server';
import imageGenerate from './showcase/fixture-image-generate.json';
import imageEdit from './showcase/fixture-image-edit.json';
import videoText from './showcase/fixture-video-text-to-video.json';
import videoImage from './showcase/fixture-video-image-to-video.json';
import preview from './showcase/fixture-preview.json';

const publications = { imageGenerate, imageEdit, videoText, videoImage, preview };
export function showcasePublicationFixture<K extends keyof typeof publications>(
  kind: K,
): (typeof publications)[K] {
  return structuredClone(publications[kind]);
}

export function showcaseModelViewFixture(kind: keyof typeof publications) {
  const { data } = showcasePublicationFixture(kind);
  return parsePublishedModel(data.model, { locale: 'en', slug: data.model.slug });
}
