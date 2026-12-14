import 'server-only';
import { ContentReadError } from './content-error';

export async function fetchContentResponse(url: URL, options: RequestInit, signal: AbortSignal) {
  const response = await fetch(url, options);
  if (signal.aborted) {
    if (response.body && !response.body.locked) void response.body.cancel().catch(() => {});
    throw new ContentReadError('unavailable');
  }
  return response;
}
