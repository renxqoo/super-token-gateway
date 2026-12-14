import 'server-only';
import { generateImage } from 'ai';
import type { ImageModelV4 } from '@ai-sdk/provider';
import { acceptsMedia } from '../contract';
import { nativeRequest } from '../native-request';
import type { Core } from './core.server';
import { rejectRequest } from './errors.server';
import type { PlaygroundInput } from './input.server';
import { readBytes } from './read-body.server';
import { binaryItem, imageItems } from './media-result.server';

export async function renderImage(core: Core, input: Extract<PlaygroundInput, { kind: 'image' }>) {
  const native = nativeRequest(input);
  const model: ImageModelV4 = {
    specificationVersion: 'v4',
    provider: 'oneaster',
    modelId: input.model,
    maxImagesPerCall: 1,
    async doGenerate({ abortSignal }) {
      const signal = abortSignal ?? core.signal;
      signal.throwIfAborted();
      const result = await core.json(native.path, {
        body: JSON.parse(native.body),
        maximum: 180 * 1024 * 1024,
        signal,
      });
      const items = await imageItems(result.data, signal, result.result_hosts);
      return {
        images: items.map(({ data }) => data),
        warnings: [],
        response: { timestamp: new Date(), modelId: input.model, headers: undefined },
      };
    },
  };
  const { images } = await generateImage({
    model,
    prompt: input.prompt,
    maxRetries: 0,
    abortSignal: core.signal,
  });
  return images.map((image) => binaryItem('image', image.uint8Array, image.mediaType));
}
export async function renderSpeech(core: Core, input: Extract<PlaygroundInput, { kind: 'audio' }>) {
  const native = nativeRequest(input);
  return readMedia(core, native.path, {
    kind: 'audio',
    maximum: 128 * 1024 * 1024,
    init: { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: native.body },
  });
}

export async function readMedia(
  core: Core,
  path: string,
  { kind, maximum, init }: { kind: 'audio' | 'video'; maximum: number; init?: RequestInit },
) {
  const response = await core.request(path, init);
  const type = response.headers.get('content-type')?.split(';')[0]?.trim() ?? '';
  if (!acceptsMedia(kind, type)) {
    void response.body?.cancel().catch(() => {});
    rejectRequest(502);
  }
  const bytes = await readBytes(response, maximum, init?.signal ?? core.signal);
  if (bytes.length === 0) rejectRequest(502);
  return { bytes, type };
}
