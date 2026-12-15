'use client';

import { Popover } from '@base-ui/react/popover';
import { useRef, useState, type ReactNode } from 'react';

import { cn } from '../../../lib/cn';

import { useDeferredPopover } from '../use-deferred-popover';
import { DeferredPopoverStatus } from '../deferred-popover-status';
function loadPopover() {
  return import('./model-capabilities-popover-content');
}

export interface ModelCapabilitiesPopoverProps {
  title: string;
  triggerLabel?: string;
  panel: ReactNode;
  children: ReactNode;
  className?: string;
}

export function ModelCapabilitiesPopover({
  title,
  triggerLabel = title,
  panel,
  children,
  className,
}: ModelCapabilitiesPopoverProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const pointerFocus = useRef(false);
  const restoreFocus = useRef(true);
  const resource = useDeferredPopover(loadPopover, trigger);
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  let content;
  if (resource.Component) {
    content = (
      <resource.Component
        title={title}
        panel={panel}
        pinned={pinned}
        close={close}
        finalFocus={() => {
          if (!restoreFocus.current) return false;
          pointerFocus.current = true;
          return trigger.current;
        }}
      />
    );
  } else if (open) {
    content = (
      <DeferredPopoverStatus failed={resource.failed} className="absolute top-full end-0 mt-1" />
    );
  } else {
    content = null;
  }
  return (
    <span className="relative inline-flex max-w-full">
      <Popover.Root
        modal={pinned ? 'trap-focus' : false}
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
            if (nextPinned)
              queueMicrotask(() => {
                close.current?.focus();
              });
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
          aria-label={triggerLabel}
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
            'inline-flex max-w-full items-center justify-center gap-0.5 rounded-sm py-1 text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring',
            className,
          )}
        >
          {children}
        </Popover.Trigger>
        {content}
      </Popover.Root>
    </span>
  );
}
