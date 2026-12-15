'use client';

import { useSyncExternalStore, type ComponentProps } from 'react';
import { ResponsiveContainer } from 'recharts';
import { cn } from '../../lib/cn';
import { ChartContext, type ChartConfig } from './chart-context';

export type { ChartConfig } from './chart-context';
export { Tooltip as ChartTooltip } from 'recharts';

function subscribeToViewport(onChange: () => void) {
  window.addEventListener('resize', onChange);
  return () => window.removeEventListener('resize', onChange);
}

function readChartScale() {
  const fontSize = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
  return (fontSize || 16) / 16;
}

export function useChartScale() {
  return useSyncExternalStore(subscribeToViewport, readChartScale, () => 1);
}

export function ChartContainer({
  className,
  children,
  config,
  style,
  ...props
}: ComponentProps<'div'> & {
  config: ChartConfig;
  children: ComponentProps<typeof ResponsiveContainer>['children'];
}) {
  const colors = Object.fromEntries(
    Object.entries(config).map(([key, item]) => [`--color-${key}`, item.color]),
  );
  return (
    <ChartContext value={config}>
      <div
        data-slot="chart"
        className={cn(
          'flex aspect-video min-w-0 justify-center text-xs [&_.recharts-cartesian-axis-tick-value]:fill-muted-foreground [&_.recharts-cartesian-grid_line]:stroke-border/60 [&_.recharts-tooltip-cursor]:stroke-border',
          className,
        )}
        style={{ ...colors, ...style }}
        {...props}
      >
        <ResponsiveContainer
          minWidth={1}
          minHeight={1}
          initialDimension={{ width: 320, height: 200 }}
        >
          {children}
        </ResponsiveContainer>
      </div>
    </ChartContext>
  );
}
