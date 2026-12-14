import { createContext, useContext, type ReactNode } from 'react';

export type ChartConfig = Record<string, { label: ReactNode; color: string }>;
export const ChartContext = createContext<ChartConfig>({});
export function useChart() {
  return useContext(ChartContext);
}
