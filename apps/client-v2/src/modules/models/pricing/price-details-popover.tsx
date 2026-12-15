'use client';
import { Popover } from '@base-ui/react/popover';
import { useContext } from 'react';
import { OverlayContainer } from '../../../components/ui/overlay-container';
import { useTranslations } from '../../../lib/i18n';
import { Icon } from '../../../components/ui/icon';
import { RateTable } from './rate-table';
export default function PriceDetailsPopover({
  name,
  rates,
  finalFocus,
}: {
  name: string;
  rates: readonly PricingRate[];
  finalFocus: () => HTMLButtonElement | false | null;
}) {
  const container = useContext(OverlayContainer);
  const billing = useTranslations('billing');
  const content = useTranslations('cmsModel');
  const catalog = useTranslations('catalog');
  return (
    <Popover.Portal container={container}>
      <Popover.Positioner
        side="bottom"
        align="end"
        sideOffset={8}
        collisionPadding={12}
        className="z-80 max-w-[calc(100vw-24px)]"
      >
        <Popover.Popup
          initialFocus={false}
          finalFocus={finalFocus}
          className="flex max-h-[min(80dvh,var(--available-height))] w-max max-w-[min(640px,calc(100vw-24px),var(--available-width))] flex-col overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground shadow-xl outline-none"
        >
          <div className="flex shrink-0 items-center justify-between gap-4 border-b px-3 py-2">
            <Popover.Title className="min-w-0 text-sm font-semibold wrap-anywhere">
              {content('pricing')} · <bdi>{name}</bdi>
            </Popover.Title>
            <Popover.Close
              aria-label={billing('close')}
              className="inline-flex size-9 shrink-0 items-center justify-center rounded-control hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
            >
              <Icon name="x" />
            </Popover.Close>
          </div>
          <div className="min-h-0 overflow-y-auto overscroll-contain">
            <RateTable rates={rates} />
          </div>
          <Popover.Description className="max-w-lg shrink-0 border-t px-3 py-2 text-xs leading-5 text-muted-foreground">
            {catalog('publicQuoteNotice')}
          </Popover.Description>
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  );
}
import type { PricingRate } from './pricing-data';
