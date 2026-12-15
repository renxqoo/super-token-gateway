'use client';

import { Popover } from '@base-ui/react/popover';
import { useRef, useState } from 'react';
import { cn } from '../../../lib/cn';
import { Icon } from '../../../components/ui/icon';

import { useTranslations } from '../../../lib/i18n';
import { needsPricingDetails, type PricingRate, type PricingSummary } from './pricing-data';
import { PriceAmount } from './price-amount';
import { PriceCategory } from './price-rate-labels';

import { useDeferredPopover } from '../use-deferred-popover';
import { DeferredPopoverStatus } from '../deferred-popover-status';
function loadPopover() {
  return import('./price-details-popover');
}

export interface PriceCellProps {
  name: string;
  rates: readonly PricingRate[];
  summaries: readonly PricingSummary[];
  compact?: boolean;
  showUnits?: boolean;
}
export function PriceCell({
  name,
  rates,
  summaries: allSummaries,
  compact = false,
  showUnits,
}: PriceCellProps) {
  const content = useTranslations('cmsModel');
  const pointerFocus = useRef(false);
  const restoreFocus = useRef(true);
  const trigger = useRef<HTMLButtonElement>(null);
  const resource = useDeferredPopover(loadPopover, trigger);
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const summaries = allSummaries.filter((summary) =>
    rates.some((rate) => rate.category === summary.category && rate.unit === summary.unit),
  );
  const detailed =
    needsPricingDetails(rates) || (compact && rates.some((rate) => rate.unit !== 'million_tokens'));
  const amounts = compact ? (
    <span className="inline-flex flex-col items-end gap-1">
      {summaries.map((summary) => (
        <span key={summary.category} className="inline-flex items-baseline justify-end gap-2">
          <span className={summaries.length > 1 ? 'text-xs text-text-tertiary' : 'sr-only'}>
            <PriceCategory category={summary.category} />
          </span>
          <PriceAmount {...summary} variant="concise" showUnit={showUnits} />
        </span>
      ))}
    </span>
  ) : (
    <dl className="space-y-1 text-sm">
      {summaries.map((summary) => (
        <div key={summary.category} className="flex items-baseline justify-center gap-x-4 gap-y-1">
          <dt className="sr-only">
            <PriceCategory category={summary.category} />
          </dt>
          <dd>
            <PriceAmount {...summary} />
          </dd>
        </div>
      ))}
    </dl>
  );
  let popoverContent = null;
  if (resource.Component) {
    popoverContent = (
      <resource.Component
        name={name}
        rates={rates}
        finalFocus={() => {
          if (!restoreFocus.current) return false;
          pointerFocus.current = true;
          return trigger.current;
        }}
      />
    );
  } else if (open) {
    popoverContent = (
      <DeferredPopoverStatus failed={resource.failed} className="absolute top-full end-0 mt-1" />
    );
  }
  return (
    <div className={cn('relative min-w-0 py-1', compact ? 'text-end' : detailed && 'pe-7')}>
      {(!compact || !detailed) && amounts}
      {detailed && (
        <Popover.Root
          open={open}
          onOpenChange={(nextOpen, details) => {
            if (resource.failed && details.reason === 'trigger-press') {
              resource.load();
              setPinned(true);
              setOpen(true);
              return;
            }
            if (nextOpen) resource.load();
            if (!nextOpen)
              restoreFocus.current =
                details.reason !== 'focus-out' && details.reason !== 'outside-press';
            if (details.reason === 'trigger-press') {
              const nextPinned = !pinned;
              setPinned(nextPinned);
              if (!nextPinned) restoreFocus.current = true;
              setOpen(nextPinned);
            } else if (
              !nextOpen &&
              pinned &&
              (details.reason === 'trigger-hover' || details.reason === 'focus-out')
            ) {
              details.cancel();
            } else {
              setOpen(nextOpen);
              if (!nextOpen) setPinned(false);
            }
          }}
        >
          <Popover.Trigger
            ref={trigger}
            openOnHover
            delay={150}
            closeDelay={150}
            onPointerDown={() => {
              pointerFocus.current = true;
            }}
            onBlur={() => {
              pointerFocus.current = false;
            }}
            onFocus={() => {
              if (!pointerFocus.current) {
                resource.load();
                setOpen(true);
              }
              pointerFocus.current = false;
            }}
            className={cn(
              'inline-flex items-center rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring',
              compact
                ? 'max-w-full cursor-pointer justify-end text-end text-sm underline decoration-muted-foreground/60 decoration-dotted underline-offset-4'
                : 'absolute -end-2 -top-2 size-7 justify-center rounded-control hover:bg-muted',
            )}
            aria-label={compact ? undefined : `${content('pricing')} · ${name}`}
          >
            {compact ? (
              <>
                <span className="sr-only">
                  {content('pricing')} · {name}:{' '}
                </span>
                {amounts}
              </>
            ) : (
              <Icon name="info" />
            )}
          </Popover.Trigger>
          {popoverContent}
        </Popover.Root>
      )}
    </div>
  );
}
