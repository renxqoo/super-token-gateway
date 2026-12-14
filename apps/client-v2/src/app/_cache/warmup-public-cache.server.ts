import 'server-only';
import { getInterfaceLanguages, getInterfacePublication } from '../../i18n/server';
import { readPublicCachePolicy } from '../../lib/cache/public-read-cache.server';
import { readContentOrigin } from '../../lib/content/server';
import { getAnnouncements } from '../../modules/announcements/server';
import { getPublishedBlogCatalog } from '../../modules/blog/server';
import { getPublishedHome, readHomeApi, readHomeCatalog } from '../../modules/home/server';
import {
  getModelFooterGroups,
  getPublicPricingCatalog,
  getPublishedModels,
} from '../../modules/models/server';
import { getPublishedSite } from '../../modules/site/server';

export function shouldWarmupPublicCache() {
  return (
    process.env.NODE_ENV === 'production' &&
    !process.env.VITEST &&
    process.env.ONEASTER_E2E_CONTENT !== '1' &&
    process.env.NEXT_PHASE !== 'phase-production-build' &&
    readPublicCachePolicy('content').freshMs > 0 &&
    readContentOrigin() !== null
  );
}

export async function warmupPublicCache() {
  try {
    const { defaultLocale } = await getInterfaceLanguages();
    const [, , homeResult] = await Promise.allSettled([
      getInterfacePublication(defaultLocale),
      getPublishedSite(defaultLocale),
      getPublishedHome(defaultLocale),
      getModelFooterGroups(defaultLocale),
      getPublishedModels(defaultLocale, {}, { categoryFacetScope: 'without-category' }),
      getPublishedBlogCatalog(defaultLocale, { pageSize: 3 }),
      getAnnouncements(defaultLocale),
      getPublicPricingCatalog(defaultLocale),
    ]);
    if (homeResult.status === 'fulfilled') {
      const { home, cards } = homeResult.value;
      await Promise.allSettled([
        readHomeCatalog(defaultLocale, cards),
        ...(home ? [readHomeApi(defaultLocale, home, cards)] : []),
      ]);
    }
  } catch {}
}

export function schedulePublicCacheWarmup() {
  if (!shouldWarmupPublicCache()) return false;
  const timer = setTimeout(() => {
    void warmupPublicCache();
  }, 50);
  timer.unref?.();
  return true;
}
