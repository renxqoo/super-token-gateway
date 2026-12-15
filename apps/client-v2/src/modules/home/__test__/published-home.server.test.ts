import { it, expect } from 'vitest';
import { parsePublishedHome } from '../server';
import sample from '../testing/home.generated';
function parse(data: unknown) {
  return parsePublishedHome(data, { locale: 'en' });
}
it('publishes four explicit groups and five ordered steps without consuming retired fields', () => {
  const home = parse(sample);
  expect(home.discovery.groups.map((group) => group.kind)).toEqual([
    'text',
    'image',
    'video',
    'audio',
  ]);
  expect(home.walkthrough.steps.map((step) => step.action)).toEqual([
    'createKey',
    'findModelId',
    'setBaseUrl',
    'sendRequest',
    'reviewUsage',
  ]);
  expect(() => parse({ ...sample, topic: {} })).toThrow();
  expect(() =>
    parse({
      ...sample,
      walkthrough: { ...sample.walkthrough, steps: sample.walkthrough.steps.toReversed() },
    }),
  ).toThrow();
  expect(() =>
    parse({
      ...sample,
      discovery: { ...sample.discovery, groups: sample.discovery.groups.slice(0, 3) },
    }),
  ).toThrow();
});
it('rejects duplicate starter references, invalid hero accents and mismatched languages', () => {
  const home = structuredClone(sample);
  const [group] = home.discovery.groups;
  group.models.splice(1, 1, group.models[0]);
  expect(() => parse(home)).toThrow();
  expect(() => parse({ ...sample, hero: { ...sample.hero, accent: 'unrelated' } })).toThrow();
  expect(() => parse({ ...sample, locale: 'zh' })).toThrow();
});

it('keeps eight selected models in order and rejects the ninth in the same group', () => {
  const data = structuredClone(sample);
  const [group] = data.discovery.groups;
  group.models = Array.from({ length: 8 }, (_, i) => `00000000-0000-4000-8000-00000000000${8 - i}`);
  const result = parse(data);
  expect(result.discovery.groups[0].models).toHaveLength(8);
  expect(result.discovery.groups[0].models.at(-1)).toBe('00000000-0000-4000-8000-000000000001');
  group.models.push('00000000-0000-4000-8000-000000000009');
  expect(() => parse(data)).toThrow('invalid-response');
});
