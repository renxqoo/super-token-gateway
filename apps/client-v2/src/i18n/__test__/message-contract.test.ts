import { readPublishedTestMessages } from '../testing/published-messages';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { assertInterfaceMessages, assertLocaleMessages } from '../message-contract';
const publishedSeeds = {
  locales: {
    en: readPublishedTestMessages('en'),
    zh: readPublishedTestMessages('zh'),
    ar: readPublishedTestMessages('ar'),
    de: readPublishedTestMessages('de'),
    fr: readPublishedTestMessages('fr'),
  },
};
import { isRecord } from '../../lib/validation';

test('the production message contract matches the handoff schema without duplicating English text', () => {
  const source: unknown = JSON.parse(
    readFileSync(resolve('docs/contracts/ui-message-contract.json'), 'utf8'),
  );
  const manifest: unknown = JSON.parse(
    readFileSync(resolve('src/i18n/message-contract.json'), 'utf8'),
  );
  if (!isRecord(source) || !Array.isArray(source.namespaces))
    throw new Error('Invalid test contract');
  expect(manifest).toEqual({
    namespaces: source.requiredNamespaces,
  });
  for (const entry of source.namespaces) {
    const namespace: unknown = entry;
    if (
      !isRecord(namespace) ||
      typeof namespace.namespace !== 'string' ||
      !Array.isArray(namespace.messages)
    )
      throw new Error('Invalid test namespace');
    const keys: string[] = [];
    const parameters: [string, object][] = [];
    const richTags: [string, unknown[]][] = [];
    for (const value of namespace.messages) {
      const message: unknown = value;
      if (
        !isRecord(message) ||
        typeof message.key !== 'string' ||
        !isRecord(message.parameters) ||
        !Array.isArray(message.richTags)
      )
        throw new Error('Invalid test message');
      keys.push(message.key);
      if (Object.keys(message.parameters).length > 0)
        parameters.push([message.key, message.parameters]);
      if (message.richTags.length > 0) richTags.push([message.key, message.richTags]);
    }
    const actual: unknown = JSON.parse(
      readFileSync(resolve(`src/i18n/message-contract/${namespace.namespace}.json`), 'utf8'),
    );
    expect(actual).toEqual({
      keys,
      parameters: Object.fromEntries(parameters),
      richTags: Object.fromEntries(richTags),
    });
  }
});

test.each(Object.entries(publishedSeeds.locales))(
  '%s published translations satisfy the current UI contract',
  (_locale, messages) => {
    expect(() => assertLocaleMessages(messages)).not.toThrow();
  },
);

test('a new language may use supported number or argument forms without copying English plural categories', () => {
  const messages = structuredClone(publishedSeeds.locales.en);
  messages.analytics.usage.count = '{count, number} richieste';
  messages.billing.resultCount = '{count} transazioni';
  messages.catalog.resultCount = '{count, plural, other {{count, number}}}{saved} · {total}';
  expect(() => assertLocaleMessages(messages)).not.toThrow();
});

test('additional published namespaces and keys do not require a new message contract', () => {
  const messages = structuredClone(publishedSeeds.locales.en);
  Reflect.set(messages, 'futureFeature', { title: 'Published future feature' });
  Reflect.set(messages.auth, 'futureLabel', 'Published future label');
  expect(() => assertLocaleMessages(messages)).not.toThrow();
});

test('runtime interface accepts missing keys and defers invalid ICU to translation use', () => {
  const messages = structuredClone(publishedSeeds.locales.en);
  Reflect.deleteProperty(messages.catalog, 'directory');
  expect(() => assertInterfaceMessages(messages)).not.toThrow();
  expect(() => assertLocaleMessages(messages)).toThrow('Invalid message keys');
  const malformed = structuredClone(publishedSeeds.locales.en);
  malformed.catalog.directory.filterModels = '<script>Catalog</script>';
  expect(() => assertInterfaceMessages(malformed)).not.toThrow();
  expect(() => assertLocaleMessages(malformed)).toThrow('Unsupported message tag');
});
test('runtime interface accepts missing translation namespaces and keys', () => {
  expect(() => assertInterfaceMessages({ catalog: { title: 'Catalog' } })).not.toThrow();
  expect(() => assertInterfaceMessages({})).not.toThrow();
});

test.each(['cmsModel', 'payments', 'keyCreation', 'support'])(
  'a published interface cannot omit its required %s messages',
  (namespace) => {
    const messages = structuredClone(publishedSeeds.locales.en);
    Reflect.deleteProperty(messages, namespace);
    expect(() => assertLocaleMessages(messages)).toThrow();
  },
);

test.each([
  [
    'missing namespace',
    (messages: typeof publishedSeeds.locales.en) => Reflect.deleteProperty(messages, 'auth'),
  ],
  [
    'empty namespace',
    (messages: typeof publishedSeeds.locales.en) => Reflect.set(messages, 'private', {}),
  ],
  [
    'missing nested message',
    (messages: typeof publishedSeeds.locales.en) =>
      Reflect.deleteProperty(messages.auth.login, 'title'),
  ],
  [
    'non-string leaf',
    (messages: typeof publishedSeeds.locales.en) => Reflect.set(messages.auth, 'password', 42),
  ],
  [
    'array leaf',
    (messages: typeof publishedSeeds.locales.en) => Reflect.set(messages.auth, 'password', []),
  ],
  [
    'blank string',
    (messages: typeof publishedSeeds.locales.en) => {
      messages.auth.password = '  ';
    },
  ],
  [
    'dotted property',
    (messages: typeof publishedSeeds.locales.en) =>
      Reflect.set(messages.auth, 'login.title', 'Ambiguous'),
  ],
  [
    'prototype property',
    (messages: typeof publishedSeeds.locales.en) =>
      Object.defineProperty(messages.auth, '__proto__', { value: 'Unsafe', enumerable: true }),
  ],
  [
    'constructor property',
    (messages: typeof publishedSeeds.locales.en) =>
      Reflect.set(messages.auth, 'constructor', 'Unsafe'),
  ],
  [
    'unknown argument',
    (messages: typeof publishedSeeds.locales.en) => {
      messages.auth.verificationCountdown = '{unexpected}';
    },
  ],
  [
    'missing argument',
    (messages: typeof publishedSeeds.locales.en) => {
      messages.auth.verificationCountdown = 'No countdown';
    },
  ],
  [
    'unsupported argument kind',
    (messages: typeof publishedSeeds.locales.en) => {
      messages.auth.verificationCountdown = '{seconds, date}';
    },
  ],
  [
    'ordinal instead of cardinal',
    (messages: typeof publishedSeeds.locales.en) => {
      messages.analytics.usage.count = '{count, selectordinal, other {#}}';
    },
  ],
  [
    'nested unknown argument',
    (messages: typeof publishedSeeds.locales.en) => {
      messages.analytics.usage.count = '{count, plural, one {{unexpected}} other {#}}';
    },
  ],
  [
    'unknown rich tag',
    (messages: typeof publishedSeeds.locales.en) => {
      messages.auth.password = '<strong>Password</strong>';
    },
  ],
  [
    'support rich tag',
    (messages: typeof publishedSeeds.locales.en) =>
      Reflect.set(messages.support, 'title', '<script>Support</script>'),
  ],
  [
    'missing ICU other',
    (messages: typeof publishedSeeds.locales.en) => {
      messages.analytics.usage.count = '{count, plural, one {#}}';
    },
  ],
  [
    'broken ICU syntax',
    (messages: typeof publishedSeeds.locales.en) => {
      messages.auth.password = '{';
    },
  ],
  [
    'oversized text',
    (messages: typeof publishedSeeds.locales.en) => {
      messages.auth.password = 'x'.repeat(16_001);
    },
  ],
  [
    'deep object',
    (messages: typeof publishedSeeds.locales.en) =>
      Reflect.set(
        messages,
        'site',
        Array.from({ length: 20 }).reduce<unknown>((value) => ({ nested: value }), 'text'),
      ),
  ],
  [
    'deep ICU',
    (messages: typeof publishedSeeds.locales.en) => {
      messages.analytics.usage.count = `${'{count, plural, other {'.repeat(20)}{count}${'}}'.repeat(20)}`;
    },
  ],
  [
    'excess ICU nodes',
    (messages: typeof publishedSeeds.locales.en) => {
      messages.analytics.usage.count = `{count, plural, other {${'#'.repeat(8001)}}}`;
    },
  ],
])('an invalid %s fails closed instead of borrowing demo messages', (_name, mutate) => {
  const messages = structuredClone(publishedSeeds.locales.en);
  mutate(messages);
  expect(() => assertLocaleMessages(messages)).toThrow();
});
