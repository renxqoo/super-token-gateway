import { beforeEach, afterEach, expect, test, vi } from 'vitest';
import { materializeContentMedia } from '../../../lib/content/server';
import { publishedMediaFixture } from '../../models/testing';
beforeEach(() => vi.stubEnv('ONEASTER_CONTENT_ORIGIN', 'https://delivery.test'));
afterEach(() => vi.unstubAllEnvs());
test('nested native default and scenario uploads resolve only through source-path bindings', () => {
  const asset = publishedMediaFixture();
  const source = {
    fields: [
      {
        id: '00000000-0000-4000-8000-000000000702',
        defaultValue: { collection: 'media', id: asset.mediaDocumentId },
      },
    ],
    scenarios: [
      {
        id: '00000000-0000-4000-8000-000000000703',
        values: {
          images: [{ collection: 'media', id: asset.mediaDocumentId }],
          prompt: 'Use this image',
        },
      },
    ],
  };
  const original = structuredClone(source);
  const result = materializeContentMedia(source, {
    'fields.00000000-0000-4000-8000-000000000702.defaultValue': asset,
    'scenarios.00000000-0000-4000-8000-000000000703.values.images.0': asset,
  });
  expect(result).toMatchObject({
    fields: [
      {
        id: '00000000-0000-4000-8000-000000000702',
        defaultValue: { url: `https://delivery.test${asset.url}` },
      },
    ],
    scenarios: [
      {
        values: {
          images: [{ url: `https://delivery.test${asset.url}` }],
          prompt: 'Use this image',
        },
      },
    ],
  });
  expect(source).toEqual(original);
});
test('ordinary strings, source links, false, zero and null remain data without guessing media URLs', () => {
  const source = {
    sourceUrl: '/v1/public/media/00000000-0000-4000-8000-000000000301',
    values: [false, 0, null, 'Use /v1/public/media/id'],
  };
  expect(materializeContentMedia(source, {})).toEqual(source);
});
test.each([{ url: '//evil.test' }, { digest: 'invalid' }, { bytes: -1 }, { width: 0 }])(
  'a malformed bound asset %j rejects instead of leaving a frontend-relative upload',
  (change) => {
    expect(() =>
      materializeContentMedia(
        { upload: null },
        { upload: { ...publishedMediaFixture(), ...change } },
      ),
    ).toThrow();
  },
);
