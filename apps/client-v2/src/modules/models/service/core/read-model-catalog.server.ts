import { createDeadline, runAbortable } from '../../../../lib/async';
import 'server-only';
import { unstable_rethrow } from 'next/navigation';
import { PublicQuoteError } from './parse-public-quotes.server';
import type { ModelCatalogResource } from '../../model-catalog-contract';

export { parseModelCatalogDetail } from './catalog-projection.server';
import { readGatewayBaseURL } from '../../../../lib/gateway-url';
import { readCatalogDetail } from './read-catalog-detail.server';
import { DEFAULT_LOCALE } from '../../../../i18n/locale-registry';
export async function readModelCatalog(
  modelId: string,
  signal?: AbortSignal,
  locale = DEFAULT_LOCALE,
): Promise<ModelCatalogResource> {
  const deadline = Date.now() + 5000;
  const lifetime = createDeadline(5000, { signal });
  try {
    const origin = readGatewayBaseURL(
      process.env.CONSOLE_API_ORIGIN ?? process.env.ONEASTER_API_ORIGIN,
    );
    if (!origin) throw new PublicQuoteError('configuration');
    if (signal?.aborted) return { status: 'unavailable' };
    const detail = await runAbortable(lifetime.signal, () =>
      readCatalogDetail(origin, modelId, { signal: lifetime.signal, deadline, locale }),
    );
    return { status: 'available', detail };
  } catch (error) {
    unstable_rethrow(error);
    return { status: 'unavailable' };
  } finally {
    lifetime.cancel();
  }
}
