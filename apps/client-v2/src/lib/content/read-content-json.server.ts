import 'server-only';
import { readContentResponse } from './content-http.server';

export async function readContentJson(
  path: string,
  query: Record<string, string | number | boolean> = {},
  options?: AbortSignal | { signal?: AbortSignal; locale?: string },
): Promise<unknown> {
  const access = options instanceof AbortSignal ? { signal: options } : (options ?? {});
  return (await readContentResponse(path, query, access)).value;
}
