import { parseContentRecord } from '../content-record.server';
import { expect, test } from 'vitest';
import { parseContentEnvelope } from '../content-envelope';

const envelope = {
  contractVersion: 'oneaster-public.v3',
  locale: 'en-GB',
  revision: 'a'.repeat(64),
  data: { models: [] },
};

test('a new aggregate keeps its actual language and revision without a bootstrap request', () => {
  expect(parseContentEnvelope(envelope, 'en-GB')).toEqual(envelope);
});

test.each([{ contractVersion: 'other.v1' }, { locale: 'en-gb' }, { revision: '' }, { data: [] }])(
  'rejects a malformed public aggregate %j',
  (change) => {
    expect(() => parseContentEnvelope({ ...envelope, ...change }, 'en-GB')).toThrow();
  },
);

test('another language cannot satisfy the requested representation', () => {
  expect(() => parseContentEnvelope(envelope, 'zh')).toThrow();
});

test.each(['1', '2026-02-30T00:00:00.000Z', 'not-a-date'])(
  'a record timestamp %s must be a real contract timestamp',
  (updatedAt) => {
    expect(() =>
      parseContentRecord({
        id: '00000000-0000-4000-8000-000000000001',
        versionId: '00000000-0000-4000-8000-000000000002',
        publishedAt: '2026-10-23T00:00:00.000Z',
        updatedAt,
        data: {},
        media: {},
        relations: {},
        seo: {},
        translations: [],
      }),
    ).toThrow();
  },
);

test.each(['oneaster-public.v2', 'oneaster-public.v73'])(
  'rejects mismatched public contract %s',
  (contractVersion) => {
    expect(() => parseContentEnvelope({ ...envelope, contractVersion })).toThrow();
  },
);
