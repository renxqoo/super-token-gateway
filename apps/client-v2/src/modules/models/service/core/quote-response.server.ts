import 'server-only';
import { unstable_rethrow } from 'next/navigation';
import { PublicQuoteError } from './parse-public-quotes.server';

export async function readQuoteResponse(response: Response, signal: AbortSignal): Promise<unknown> {
  const length = response.headers.get('content-length');
  if (
    !/^application\/(?:[a-z0-9.+-]*\+)?json(?:\s*;|$)/i.test(
      response.headers.get('content-type') ?? '',
    ) ||
    (length !== null && (!/^\d+$/.test(length) || Number(length) > 2097152))
  )
    throw new PublicQuoteError('invalid-response');
  const reader = response.body?.getReader();
  if (!reader) throw new PublicQuoteError('invalid-response');
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener('abort', cancel, { once: true });
  if (signal.aborted) cancel();
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let bytes = 0;
    let result = '';
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > 2097152) throw new PublicQuoteError('invalid-response');
      result += decoder.decode(part.value, { stream: true });
    }
    return JSON.parse(result + decoder.decode()) as unknown;
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof PublicQuoteError) throw error;
    throw new PublicQuoteError('invalid-response');
  } finally {
    signal.removeEventListener('abort', cancel);
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
