import { z } from 'zod';
import { acceptsMedia, maxMediaBytes, type MediaKind } from './contract';

export interface MediaOutput {
  blob: Blob;
  text?: string;
}
const itemSchema = z.object({
  type: z.enum(['image', 'video', 'audio', 'text']),
  mime_type: z.string(),
  data: z
    .string()
    .max(Math.ceil(maxMediaBytes / 3) * 4)
    .optional(),
  text: z.string().max(1_000_000).optional(),
});
const batchSchema = z.object({ items: z.array(itemSchema).min(1).max(32) });
export async function readMediaOutputs(
  kind: MediaKind,
  response: Response,
): Promise<MediaOutput[]> {
  const type = response.headers.get('content-type')?.split(';')[0]?.trim() ?? '';
  if (Number(response.headers.get('content-length')) > maxMediaBytes)
    throw new Error('Oversized media');
  if (type === 'application/json') {
    const { items } = batchSchema.parse(await response.json());
    const outputs = items.map((item) => readOutput(kind, item));
    if (outputs.reduce((size, output) => size + output.blob.size, 0) > maxMediaBytes)
      throw new Error('Oversized batch');
    return outputs;
  }
  if (!acceptsMedia(kind, type)) {
    void response.body?.cancel().catch(() => {});
    throw new Error('Invalid media type');
  }
  const blob = await response.blob();
  if (blob.size === 0 || blob.size > maxMediaBytes) throw new Error('Invalid media size');
  return [{ blob }];
}
function readOutput(kind: MediaKind, item: z.infer<typeof itemSchema>): MediaOutput {
  if (item.type === 'text') {
    if (
      kind !== 'audio' ||
      item.mime_type !== 'text/plain' ||
      item.text === undefined ||
      item.data !== undefined
    )
      throw new Error('Invalid text');
    const { text } = item;
    return { text, blob: new Blob([text], { type: 'text/plain' }) };
  }
  if (
    item.type !== kind ||
    !acceptsMedia(kind, item.mime_type) ||
    typeof item.data !== 'string' ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(item.data) ||
    item.data.length % 4 !== 0
  )
    throw new Error('Invalid media');
  const bytes = Uint8Array.from(atob(item.data), (character) => character.charCodeAt(0));
  if (bytes.length === 0) throw new Error('Invalid media size');
  return { blob: new Blob([bytes], { type: item.mime_type }) };
}

export interface Generation {
  id: string;
  prompt: string;
  url: string;
  type: string;
  size: number;
  text?: string;
}
export function generation(prompt: string, { blob, text }: MediaOutput): Generation {
  return {
    id: crypto.randomUUID(),
    url: URL.createObjectURL(blob),
    prompt,
    type: blob.type,
    size: blob.size,
    ...(text === undefined ? {} : { text }),
  };
}
export function revoke(items: readonly Generation[]) {
  for (const item of items) URL.revokeObjectURL(item.url);
}
