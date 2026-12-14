import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isRecord } from '../../lib/validation';
import { assertLocaleMessages } from '../message-contract';

const source: unknown = JSON.parse(
  readFileSync(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      '../../../docs/contracts/ui-message-seeds.json',
    ),
    'utf8',
  ),
);
if (!isRecord(source) || !isRecord(source.locales)) throw new Error('Invalid published test seeds');
const seeds = source.locales;

export function readPublishedTestMessages(locale: string) {
  const messages: unknown = structuredClone(seeds[locale]);
  assertLocaleMessages(messages);
  return messages;
}
