import { expect, test } from 'vitest';
import { isRecord } from '../../lib/validation';
import { assertLocaleMessages } from '../message-contract';
import { readPublishedTestMessages } from '../testing/published-messages';

test('media creation messages cannot omit the required count parameter', () => {
  const messages = structuredClone(readPublishedTestMessages('en'));
  const { create } = messages.mediaStudio;
  if (!isRecord(create)) throw new Error('Missing creation messages');
  create.promptHelp = 'No parameter';
  expect(() => assertLocaleMessages(messages)).toThrow('Message arguments do not match');
});
