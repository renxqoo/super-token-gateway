'use client';
import { Popover } from '@base-ui/react/popover';
import { useContext, type RefObject } from 'react';
import { OverlayContainer } from '../../../components/ui/overlay-container';
import { useTranslations } from '../../../lib/i18n';
import { X } from 'lucide-react';
export default function ModelCapabilitiesPopoverContent({
  title,
  panel,
  pinned,
  close,
  finalFocus,
}: {
  title: string;
  panel: ReactNode;
  pinned: boolean;
  close: RefObject<HTMLButtonElement | null>;
  finalFocus: () => HTMLButtonElement | false | null;
}) {
  const container = useContext(OverlayContainer);
  const billing = useTranslations('billing');

  return (
    <Popover.Portal container={container}>
      <Popover.Positioner
        side="bottom"
        align="center"
        sideOffset={8}
        collisionPadding={12}
        className="z-80 max-w-[calc(100vw-24px)]"
      >
        <Popover.Popup
          initialFocus={pinned}
          finalFocus={finalFocus}
          className="@container flex max-h-[min(80dvh,var(--available-height))] w-[440px] max-w-[min(calc(100vw-24px),var(--available-width))] flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-lg outline-none"
        >
          <div className="flex shrink-0 items-center justify-between gap-3 border-b px-4 py-2">
            <Popover.Title className="min-w-0 text-sm font-medium wrap-anywhere">
              {title}
            </Popover.Title>
            <Popover.Close
              ref={close}
              aria-label={billing('close')}
              className="inline-flex size-9 shrink-0 items-center justify-center rounded-control hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
            >
              <X className="size-4" aria-hidden="true" />
            </Popover.Close>
          </div>
          <div className="min-h-0 overflow-y-auto overscroll-contain p-4">{panel}</div>
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  );
}
import type { ReactNode } from 'react';
