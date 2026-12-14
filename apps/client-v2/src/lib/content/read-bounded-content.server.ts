import 'server-only';
import { ContentReadError } from './content-error';

import { contentBudgets } from './content-policy';

const maximumBytes = contentBudgets.jsonMaximumBytes;

export async function readBoundedJson(response: Response): Promise<unknown> {
  const advertisedLength = response.headers.get('content-length');
  if (
    advertisedLength !== null &&
    (!/^\d+$/.test(advertisedLength) || Number(advertisedLength) > maximumBytes)
  )
    throw new ContentReadError('invalid-response');
  const reader = response.body?.getReader();
  if (!reader) throw new ContentReadError('invalid-response');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximumBytes) throw new ContentReadError('invalid-response');
      try {
        text += decoder.decode(value, { stream: true });
      } catch {
        throw new ContentReadError('invalid-response');
      }
    }
    try {
      text += decoder.decode();
      return JSON.parse(text) as unknown;
    } catch {
      throw new ContentReadError('invalid-response');
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
