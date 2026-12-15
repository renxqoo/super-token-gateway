import { expect, test } from 'vitest';

import { assertInterfaceMessages, hasMessageNamespace } from '../message-contract';
import { playgroundMessages } from '../testing/playground-messages';
test('an existing interface remains valid while Playground publication is absent', () => {
  expect(() => assertInterfaceMessages({})).not.toThrow();
  expect(hasMessageNamespace({}, 'playground')).toBe(false);
  expect(hasMessageNamespace({}, 'unknown')).toBe(false);
});

test('an additional published namespace does not hide a complete Playground publication', () => {
  const messages = { ...playgroundMessages('en'), publishedFeature: { title: 'Published' } };
  expect(hasMessageNamespace(messages, 'playground')).toBe(true);
});

test('a CMS-configured optional key does not hide a complete Playground publication', () => {
  const { playground } = playgroundMessages('en');
  expect(
    hasMessageNamespace(
      { playground: { ...playground, configuredDescription: 'New CMS copy' } },
      'playground',
    ),
  ).toBe(true);
});

test.each([{ demoLabel: '' }, {}, { demoLabel: null }, { demoLabel: ['Unexpected structure'] }])(
  'unrelated site messages do not close a complete Playground namespace: %j',
  (site) => {
    const messages = { ...playgroundMessages('en'), site };
    expect(hasMessageNamespace(messages, 'playground')).toBe(true);
  },
);

test('whole interface validation still rejects empty text in an unrelated namespace', () => {
  expect(() =>
    assertInterfaceMessages({ ...playgroundMessages('en'), site: { demoLabel: '' } }),
  ).toThrow('Invalid message text');
});

test('unrelated messages cannot make an invalid or missing Playground namespace accessible', () => {
  const messages = { ...playgroundMessages('en'), site: { demoLabel: '' } };
  const incomplete = structuredClone(messages);
  Reflect.deleteProperty(incomplete.playground, 'systemPrompt');
  expect(hasMessageNamespace(incomplete, 'playground')).toBe(false);
  expect(hasMessageNamespace({ site: messages.site }, 'playground')).toBe(false);
  expect(
    hasMessageNamespace(
      { ...messages, playground: { ...messages.playground, invalidExtraKey: '' } },
      'playground',
    ),
  ).toBe(false);
  for (const systemPrompt of ['', ' ', '{unexpected}', '<script>Prompt</script>'])
    expect(
      hasMessageNamespace(
        { ...messages, playground: { ...messages.playground, systemPrompt } },
        'playground',
      ),
    ).toBe(false);
});

test.each([
  ['estimate', '{unknown}'],
  ['remove', 'Remove'],
] as const)('%s rejects a missing or unknown argument', (key, value) => {
  const messages = playgroundMessages('en');
  expect(
    hasMessageNamespace({ playground: { ...messages.playground, [key]: value } }, 'playground'),
  ).toBe(false);
});

test.each(['replaceReference', 'moveReferenceUp', 'moveReferenceDown'] as const)(
  '%s requires a file name argument that supports text',
  (key) => {
    const messages = playgroundMessages('en');
    for (const value of ['Missing name', '{other}', '{name, number}'])
      expect(
        hasMessageNamespace({ playground: { ...messages.playground, [key]: value } }, 'playground'),
      ).toBe(false);
  },
);

test('media history publications reject missing or malformed messages', () => {
  const messages = playgroundMessages('en');
  const incomplete = structuredClone(messages);
  Reflect.deleteProperty(incomplete.playground, 'mediaHistoryUnavailable');
  expect(hasMessageNamespace(incomplete, 'playground')).toBe(false);
  for (const value of [' ', '{', '<script>History unavailable</script>', '{unexpected}'])
    expect(
      hasMessageNamespace(
        { playground: { ...messages.playground, mediaHistoryUnavailable: value } },
        'playground',
      ),
    ).toBe(false);
});

test.each(['{seconds}', '{seconds, date}', '{unknown, number}'])(
  'retry delay rejects a parameter without numeric seconds: %s',
  (retryAfter) => {
    const messages = playgroundMessages('en');
    expect(
      hasMessageNamespace({ playground: { ...messages.playground, retryAfter } }, 'playground'),
    ).toBe(false);
  },
);
