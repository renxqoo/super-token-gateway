import { parsePublishedModel } from '../service/cms/parse-published-model.server';
import { publishedModelFixture } from './published-model';
export {
  publishedModelFixture,
  publishedCardFixture,
  publishedEnvelopeFixture,
  publishedPageFixture,
  publishedParameterReferenceFixture,
  publishedRecordFixture,
  publishedViewPageFixture,
  publishedMediaFixture,
} from './published-model';
export function publishedModelViewFixture() {
  return parsePublishedModel(publishedModelFixture(), { locale: 'en', slug: 'demo-orion-text-v1' });
}
export { showcaseViewFixture, remixShowcaseFixture } from './showcase';
export { showcasePublicationFixture, showcaseModelViewFixture } from './showcase-publication';
