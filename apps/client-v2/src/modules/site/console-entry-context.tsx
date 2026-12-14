'use client';

import { createContext, useContext } from 'react';

export const ConsoleEntryContext = createContext(false);

export function useAnonymousConsoleEntry() {
  return useContext(ConsoleEntryContext);
}
