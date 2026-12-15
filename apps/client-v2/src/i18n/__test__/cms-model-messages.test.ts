import { expect, test } from 'vitest';
import { assertLocaleMessages } from '../message-contract';
import { readPublishedTestMessages } from '../testing/published-messages';

test.each([
  [
    'documentation label missing',
    (messages: ReturnType<typeof readPublishedTestMessages>) =>
      Reflect.deleteProperty(messages.cmsModel, 'documentationTitle'),
  ],
  [
    'documentation feedback blank',
    (messages: ReturnType<typeof readPublishedTestMessages>) => {
      messages.cmsModel.documentationUnavailable = ' ';
    },
  ],
  [
    'JSON limit argument missing',
    (messages: ReturnType<typeof readPublishedTestMessages>) => {
      messages.cmsModel.jsonConstraints = 'JSON: {depth} levels and {entries} entries.';
    },
  ],
  [
    'plural used as date',
    (messages: ReturnType<typeof readPublishedTestMessages>) => {
      messages.cmsModel.unitImage = '{count, date}';
    },
  ],
  [
    'unapproved rich text',
    (messages: ReturnType<typeof readPublishedTestMessages>) => {
      messages.cmsModel.documentationTitle = '<strong>Documentation</strong>';
    },
  ],
])('invalid model documentation messages fail closed: %s', (_symptom, mutate) => {
  const messages = structuredClone(readPublishedTestMessages('en'));
  mutate(messages);
  expect(() => assertLocaleMessages(messages)).toThrow();
});
