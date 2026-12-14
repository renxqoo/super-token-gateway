import 'server-only';
import { parseContentEnvelope } from './content-envelope';
import { readContentJson } from './read-content-json.server';

export async function readPublicEnvelope(
  path: string,
  query: Record<string, string | number | boolean> = {},
  options?: AbortSignal | { signal?: AbortSignal; locale?: string },
) {
  return parseContentEnvelope(
    await readContentJson(path, query, options),
    typeof query.locale === 'string' ? query.locale : undefined,
  );
}
