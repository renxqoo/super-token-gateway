export { publishedNavigationFixture } from './navigation-menu';
import sample from './site.json';
import { parsePublishedSite } from '../server';

export function publishedSiteFixture() {
  return parsePublishedSite(structuredClone(sample), sample.locale);
}
