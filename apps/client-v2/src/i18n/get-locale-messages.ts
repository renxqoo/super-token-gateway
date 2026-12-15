import 'server-only';
import { cache } from 'react';
import { readInterface } from './service/read-interface.server';
export type { InterfaceMessages, LocaleMessages } from './message-contract';

export const getLocaleMessages = cache(
  async (locale: string) => (await readInterface(locale)).messages,
);
