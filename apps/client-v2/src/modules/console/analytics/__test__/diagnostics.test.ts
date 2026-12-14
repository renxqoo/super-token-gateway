import { expect, test } from 'vitest';
import {
  filterDiagnostics,
  groupDiagnosticsByModel,
  summarizeDiagnostics,
  type DiagnosticRecord,
} from '../diagnostics';

const first: DiagnosticRecord = {
  id: 'a',
  requestId: 'request-a',
  model: 'a',
  chargeMicro: '10001',
  inputTokens: '9007199254740993',
  outputTokens: '0',
  durationMs: 0,
  createdAt: null,
  diagnostics: {
    outcome: 'success',
    cacheHit: false,
    firstTokenMs: 0,
    key: { id: 'one', name: 'Test' },
  },
};
const second: DiagnosticRecord = {
  ...first,
  id: 'b',
  requestId: 'request-b',
  chargeMicro: '1',
  inputTokens: '1',
  durationMs: 35,
  diagnostics: {
    outcome: 'error',
    errorCode: 'LIMIT',
    cacheHit: false,
    key: { id: 'two', name: 'Test' },
  },
};

test('incomplete timing stays unknown without hiding measured zeroes or losing large token counts', () => {
  expect(summarizeDiagnostics([first, second])).toEqual({
    success: 0.5,
    cache: 0,
    mean: 17.5,
    firstToken: null,
    input: 9007199254740994n,
    output: 0n,
    charge: 10002n,
  });
  expect(
    summarizeDiagnostics([first, { ...second, diagnostics: undefined, chargeMicro: null }]),
  ).toMatchObject({ success: null, cache: null, charge: null });
  expect(summarizeDiagnostics([])).toMatchObject({
    mean: null,
    charge: null,
    input: null,
    output: null,
  });
});

test('model summaries combine different keys and omit records with no model', () => {
  const records = [
    { ...first, id: 'c', model: 'other' },
    first,
    second,
    { ...first, id: 'd', model: null },
  ];
  const groups = groupDiagnosticsByModel(records);
  expect(groups.map((row) => [row.model, row.requests, row.charge])).toEqual([
    ['a', 2, 10002n],
    ['other', 1, 10001n],
  ]);
});

test('diagnostic search and status filters apply within the selected model', () => {
  const records = [first, second, { ...second, id: 'c', model: 'other' }];
  const filter = { search: 'limit', status: 'error', model: 'a' };
  expect(filterDiagnostics(records, filter).map((row) => row.id)).toEqual(['b']);
  expect(filterDiagnostics(records, { ...filter, status: 'success' })).toEqual([]);
  expect(filterDiagnostics(records, { ...filter, search: 'request-a' })).toEqual([]);
  expect(filterDiagnostics(records, { ...filter, model: 'other' }).map((row) => row.id)).toEqual([
    'c',
  ]);
});
