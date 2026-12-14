import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { observeVideo } from '../service/video.server';
import { videoReceiptSigner } from '../service/video-receipt.server';
import { access, mockGateway, mp4, stubReceiptConfig } from './gateway-fixture';

beforeEach(stubReceiptConfig);
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test('a completed video can be downloaded after the short status-query deadline', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  const content = Promise.withResolvers<Response>();
  mockGateway('runway', 'openai-video', (path) => {
    if (path === '/pg/videos/video_slow')
      return Response.json({ id: 'video_slow', model: 'runway', status: 'completed' });
    expect(path).toBe('/pg/videos/video_slow/content');
    return content.promise;
  });
  const proof = videoReceiptSigner(access, 'runway')('video_slow');
  const request = new Request(
    `https://oneaster.example/api/playground?video=video_slow&model=runway&proof=${encodeURIComponent(proof)}`,
  );
  const observation = observeVideo(request, access, new Headers());
  await vi.advanceTimersByTimeAsync(21_000);
  content.resolve(new Response(mp4, { headers: { 'Content-Type': 'video/mp4' } }));

  const response = await observation;
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(mp4);
});
