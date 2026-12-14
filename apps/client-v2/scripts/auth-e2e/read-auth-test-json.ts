import type { IncomingMessage } from 'node:http';

export async function readAuthTestJson(
  request: IncomingMessage,
): Promise<Record<string, unknown> | null> {
  request.setEncoding('utf8');
  let text = '';
  for await (const chunk of request) {
    if (typeof chunk !== 'string') return null;
    text += chunk;
    if (Buffer.byteLength(text) > 8192) return null;
  }
  try {
    const value: unknown = JSON.parse(text);
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value))
      : null;
  } catch {
    return null;
  }
}
