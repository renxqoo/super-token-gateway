import { expect, test } from 'vitest';
import { isPlaygroundValue, playgroundValueError } from '../playground-json';
import { validatePlaygroundInputs } from '../playground-validation';
import { parseModelPageContent } from '../parse-model-content';
import { modelPageFixture } from '../testing/model-page';

function nested(levels: number): unknown {
  let value: unknown = null;
  for (let i = 0; i < levels; i += 1) value = [value];
  return value;
}

test('structured JSON preserves nested null, zero and false while top-level null and non-JSON values are rejected', () => {
  expect(isPlaygroundValue({ items: [null, 0, false, { text: '你好 🎨' }] })).toBe(true);
  for (const value of [
    null,
    undefined,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    new Date(),
    new Map(),
    { bad: undefined },
    { bad: () => 1 },
    [1, Number.NaN],
    Array(2),
  ])
    expect(isPlaygroundValue(value)).toBe(false);
});

test('JSON depth and entry boundaries allow the documented limits and reject wider, deeper and cyclic values', () => {
  expect(playgroundValueError(nested(8))).toBeNull();
  expect(playgroundValueError(nested(9))).toBe('range');
  expect(playgroundValueError(Array(256).fill(null))).toBeNull();
  expect(playgroundValueError(Array(257).fill(null))).toBe('range');
  expect(playgroundValueError([Array(128).fill(0), Array(126).fill(0)])).toBeNull();
  expect(playgroundValueError([Array(128).fill(0), Array(127).fill(0)])).toBe('range');
  const cyclic: unknown[] = [];
  cyclic.push(cyclic);
  expect(isPlaygroundValue(cyclic)).toBe(false);
});

test('serialized JSON measures Unicode characters including JSON syntax and rejects dangerous keys at every level', () => {
  expect(playgroundValueError(['🎨'.repeat(11996)])).toBeNull();
  expect(playgroundValueError(['🎨'.repeat(11997)])).toBe('range');
  for (const key of ['__proto__', 'constructor', 'prototype']) {
    expect(playgroundValueError(JSON.parse(`{"${key}":1}`))).toBe('type');
    expect(playgroundValueError(JSON.parse(`{"nested":[{"${key}":null}]}`))).toBe('type');
  }
});

test('required containers must have entries and optional API values must retain their declared structured type', () => {
  const page = modelPageFixture();
  page.playground.fields = [
    { name: 'messages', label: 'Messages', type: 'array', required: true },
    { name: 'format', label: 'Format', type: 'object', required: false },
  ];
  expect(validatePlaygroundInputs(page, { messages: [], format: {} }, 'standard')).toEqual({
    ok: false,
    errors: { messages: 'required' },
  });
  expect(validatePlaygroundInputs(page, { messages: ['ok'], format: '' }, 'standard')).toEqual({
    ok: false,
    errors: { format: 'type' },
  });
  expect(validatePlaygroundInputs(page, { messages: '{}', format: [] }, 'standard')).toEqual({
    ok: false,
    errors: { messages: 'type', format: 'type' },
  });
  expect(validatePlaygroundInputs(page, { messages: ['ok'], format: null }, 'standard')).toEqual({
    ok: false,
    errors: { format: 'type' },
  });
  page.playground.fields[1].required = true;
  expect(validatePlaygroundInputs(page, { messages: [null], format: {} }, 'standard')).toEqual({
    ok: false,
    errors: { format: 'required' },
  });
});

test('CMS defaults and saved examples retain structured values and reject unsafe nested records', () => {
  const page = modelPageFixture();
  page.playground.fields.push({
    name: 'tools',
    label: 'Tools',
    type: 'array',
    required: false,
    defaultValue: [{ type: 'function', options: null }],
  });
  page.examples[0].settings = { tools: [{ type: 'function', options: { enabled: false } }] };
  const parsed = parseModelPageContent(page);
  expect(parsed.playground.fields.at(-1)?.defaultValue).toEqual([
    { type: 'function', options: null },
  ]);
  expect(parsed.examples[0].settings.tools).toEqual([
    { type: 'function', options: { enabled: false } },
  ]);
  page.examples[0].settings.tools = JSON.parse('[{"constructor":{"polluted":true}}]');
  expect(() => parseModelPageContent(page)).toThrow('Invalid CMS playground value');
});

test('source container cardinality limits reject unsupported array lengths and object property counts', () => {
  const page = modelPageFixture();
  page.playground.fields = [
    { name: 'images', label: 'Images', type: 'array', required: true, min: 2, max: 3 },
    { name: 'options', label: 'Options', type: 'object', required: false, max: 1 },
  ];
  expect(validatePlaygroundInputs(page, { images: ['a'], options: {} }, 'standard')).toMatchObject({
    ok: false,
    errors: { images: 'range' },
  });
  expect(
    validatePlaygroundInputs(
      page,
      { images: ['a', 'b', 'c', 'd'], options: { a: 1, b: 2 } },
      'standard',
    ),
  ).toMatchObject({ ok: false, errors: { images: 'range', options: 'range' } });
  expect(
    validatePlaygroundInputs(page, { images: ['a', 'b'], options: { a: 1 } }, 'standard').ok,
  ).toBe(true);
  page.playground.fields[0].max = 2.5;
  expect(() => parseModelPageContent(page)).toThrow('Invalid CMS range');
});
