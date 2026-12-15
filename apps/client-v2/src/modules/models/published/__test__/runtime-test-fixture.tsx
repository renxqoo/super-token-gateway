import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { NextIntlClientProvider } from 'next-intl';
import { render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { assertLocaleMessages } from '../../../../i18n/message-contract';
import { isRecord } from '../../../../lib/validation';
import { NavigationStateProvider } from '../../../../lib/navigation-state';
import type { PublicModelQuotes } from '../../model-runtime-contract';
import type { PublishedModelFacets } from '../../published-model-contract';

function readMessages() {
  const seed: unknown = JSON.parse(
    readFileSync(resolve('docs/contracts/ui-message-seeds.json'), 'utf8'),
  );
  if (!isRecord(seed) || !isRecord(seed.locales))
    throw new Error('Missing complete publication fixture');
  const messages = seed.locales.en;
  assertLocaleMessages(messages);
  return messages;
}
export const runtimeMessages = readMessages();
export const noQuotes: PublicModelQuotes = { status: 'available', quotes: [] };
export const runtimeFacets: PublishedModelFacets = {
  locale: 'en',
  categories: [
    { value: 'text', label: 'Text', count: 3, showInFilters: true },
    { value: 'image', label: 'Image', count: 0, showInFilters: true },
    { value: 'video', label: 'Video', count: 0, showInFilters: true },
    { value: 'audio', label: 'Audio', count: 0, showInFilters: true },
  ],
  developers: [{ value: 'OneAster', count: 3 }],
  tasks: [{ value: 'coding', count: 3 }],
  inputModalities: [{ value: 'text', count: 3 }],
  outputModalities: [{ value: 'text', count: 3 }],
  capabilities: [{ value: 'streaming', count: 3 }],
};
function RuntimeProvider({ children }: { children: ReactNode }) {
  return (
    <NextIntlClientProvider locale="en" messages={runtimeMessages} timeZone="UTC">
      <NavigationStateProvider>{children}</NavigationStateProvider>
    </NextIntlClientProvider>
  );
}

export function renderRuntime(children: ReactNode) {
  return render(children, { wrapper: RuntimeProvider });
}

export const noCatalog = { status: 'available', detail: null } as const;
