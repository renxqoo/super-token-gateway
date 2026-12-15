import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { mockGateway, payload, png, run, stubReceiptConfig } from './gateway-fixture';
import { getPublishedModel } from '../../models/server';
import { publishedModelViewFixture, remixShowcaseFixture } from '../../models/testing';
import { recoveryMetadata } from '../service/recovery-metadata.server';
vi.mock('../../models/server', async (original) => ({
  ...(await original<object>()),
  getPublishedModel: vi.fn(),
}));
const item = remixShowcaseFixture({
  operation: 'image.generate',
  prompt: 'Original image',
  settings: { resolution: '2K', aspectRatio: '16:9' },
  references: [],
});
const model = { ...publishedModelViewFixture(), modelId: 'nano-banana-pro', showcase: [item] };
const source = {
  modelDocumentId: model.id,
  modelVersionId: model.revision,
  showcaseId: item.id,
  recipeHash: item.recipeHash,
  applyId: '00000000-0000-4000-8000-000000000777',
  modified: true,
};
beforeEach(() => {
  stubReceiptConfig();
  vi.mocked(getPublishedModel).mockResolvedValue(model);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
test('verified showcase provenance is carried only in one bounded header while the frozen native body and modified private prompt are unchanged', async () => {
  const nativeBody =
    '{ "model":"nano-banana-pro", "prompt":"  银色肖像  ", "n":1, "resolution":"1K", "aspect_ratio":"1:1", "response_format":"b64_json" }';
  let posts = 0;
  mockGateway('nano-banana-pro', 'image-generation', (_path, init) => {
    posts++;
    expect(init.body).toBe(nativeBody);
    const header = new Headers(init.headers).get('X-OneAster-Creation-Source');
    expect(header).toBeTruthy();
    expect(Buffer.byteLength(header ?? '')).toBeLessThanOrEqual(1024);
    expect(JSON.parse(Buffer.from(header ?? '', 'base64url').toString())).toEqual(source);
    expect(init.body).not.toContain('creationSource');
    return Response.json({ data: [{ b64_json: Buffer.from(png).toString('base64') }] });
  });
  const response = await run(
    payload('nano-banana-pro', 'image.generate', {
      prompt: '  银色肖像  ',
      settings: { resolution: '1K', aspectRatio: '1:1' },
      nativeBody,
      creationSource: source,
    }),
  );
  expect(response.status).toBe(200);
  expect(posts).toBe(1);
});
test.each([
  { ...source, modelVersionId: '00000000-0000-4000-8000-000000000888' },
  { ...source, recipeHash: 'b'.repeat(64) },
  { ...source, privatePrompt: 'must be ignored' },
  { ...source, applyId: 'x'.repeat(2000) },
])(
  'invalid or stale attribution never blocks a valid custom request or reaches the native supplier %j',
  async (creationSource) => {
    mockGateway('nano-banana-pro', 'image-generation', (_path, init) => {
      expect(new Headers(init.headers).has('X-OneAster-Creation-Source')).toBe(false);
      return Response.json({ data: [{ b64_json: Buffer.from(png).toString('base64') }] });
    });
    expect(
      (
        await run(
          payload('nano-banana-pro', 'image.generate', {
            prompt: 'Custom input',
            settings: { resolution: '1K', aspectRatio: '1:1' },
            creationSource,
          }),
        )
      ).status,
    ).toBe(200);
  },
);
test('an owned original snapshot decodes optional source while unknown charges remain unknown and invalid analysis metadata is ignored', () => {
  const snapshot = {
    request_id: 'original',
    request_path: '/pg/images/generations',
    status: 'unknown',
    result_available: false,
    charge_quota: null,
    billing_state: 'unknown',
    creation_source: source,
  };
  expect(recoveryMetadata(snapshot)).toMatchObject({
    creation_source: source,
    charge_quota: null,
    billing_state: 'unknown',
    retry_allowed: false,
  });
  expect(
    recoveryMetadata({ ...snapshot, creation_source: { ...source, prompt: 'private' } }),
  ).not.toHaveProperty('creation_source');
});
