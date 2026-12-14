'use client';

import { Dialog as DialogPrimitive } from '@base-ui/react/dialog';
import {
  useContext,
  useEffect,
  useEffectEvent,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react';
import { OverlayContainer } from './overlay-container';
import { Icon } from './icon';
import { cn } from '../../lib/cn';

interface DialogProps {
  title: string;
  description?: string;
  closeLabel: string;
  closeDisabled?: boolean;
  headerBorder?: boolean;
  hideHeader?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
  finalFocus?: ComponentProps<typeof DialogPrimitive.Popup>['finalFocus'];
  size?: 'default' | 'compact' | 'fullscreen';
  onKeyDown?: ComponentProps<typeof DialogPrimitive.Popup>['onKeyDown'];
  className?: string;
}

function headerSpacingClass(
  fullscreen: boolean,
  size: 'default' | 'compact' | 'fullscreen',
  headerBorder: boolean,
) {
  if (fullscreen) return '';
  if (size === 'compact') return 'min-h-14 px-6 pt-5 pb-3';
  if (headerBorder) return 'min-h-[72px] px-6 py-4 max-md:px-5 max-[681px]:py-3.5';
  return 'px-7 pt-7 pb-2 max-md:px-5';
}

function contentSpacingClass({
  fullscreen,
  hideHeader,
  size,
  headerBorder,
}: {
  fullscreen: boolean;
  hideHeader: boolean;
  size: 'default' | 'compact' | 'fullscreen';
  headerBorder: boolean;
}) {
  if (fullscreen) return '';
  if (hideHeader) return 'p-7 max-md:p-5';
  if (size === 'compact') return 'p-6';
  if (headerBorder) return 'p-6 sm:p-7';
  return 'px-7 pt-3 pb-7 max-md:px-5';
}

function DialogHeader({
  title,
  description,
  closeLabel,
  closeDisabled,
  headerBorder,
  size,
}: {
  title: string;
  description?: string;
  closeLabel: string;
  closeDisabled?: boolean;
  headerBorder: boolean;
  size: 'default' | 'compact' | 'fullscreen';
}) {
  const fullscreen = size === 'fullscreen';
  return (
    <div
      className={cn(
        fullscreen
          ? 'pointer-events-none absolute end-0 top-0 z-30 p-3 sm:p-4'
          : 'relative z-1 flex items-start justify-between gap-4 bg-popover',
        !fullscreen && headerBorder && 'border-b border-divider',
        headerSpacingClass(fullscreen, size, headerBorder),
      )}
    >
      <div className="min-w-0">
        <DialogPrimitive.Title
          className={
            fullscreen
              ? 'sr-only'
              : 'm-0 text-[21px] leading-snug font-bold tracking-tight text-foreground max-[681px]:text-lg'
          }
        >
          {title}
        </DialogPrimitive.Title>
        {!fullscreen && description && (
          <p className="mt-1 text-[13.5px] leading-relaxed text-on-surface-variant">
            {description}
          </p>
        )}
      </div>
      <DialogPrimitive.Close
        className={cn(
          'inline-flex size-8 shrink-0 items-center justify-center rounded-full focus-visible:outline-2 disabled:cursor-not-allowed disabled:opacity-50',
          fullscreen
            ? 'pointer-events-auto bg-black/60 text-white hover:bg-white/15 focus-visible:outline-white'
            : 'bg-surface-low text-on-surface-variant hover:bg-surface-container hover:text-foreground',
        )}
        aria-label={closeLabel}
        disabled={closeDisabled}
      >
        <Icon name="x" />
      </DialogPrimitive.Close>
    </div>
  );
}

export function Dialog({
  title,
  description,
  closeLabel,
  closeDisabled,
  headerBorder = true,
  hideHeader = false,
  open,
  onOpenChange,
  children,
  finalFocus,
  size = 'default',
  className,
  onKeyDown,
}: DialogProps) {
  const container = useContext(OverlayContainer);
  const fullscreen = size === 'fullscreen';
  const [popup, setPopup] = useState<HTMLDivElement | null>(null);
  useVideoControlDismissal(popup, open, onOpenChange);
  return (
    <DialogPrimitive.Root open={open} onOpenChange={(nextOpen) => onOpenChange(nextOpen)}>
      <DialogPrimitive.Portal container={container}>
        <DialogPrimitive.Backdrop
          className={cn(
            'fixed inset-0 z-90',
            fullscreen ? 'bg-black/95' : 'bg-slate-950/45 backdrop-blur-[4px] dark:bg-black/60',
          )}
        />
        <DialogPrimitive.Popup
          ref={setPopup}
          className={cn(
            'site-dialog fixed z-100 m-0 flex flex-col overflow-hidden overscroll-contain p-0',
            fullscreen
              ? 'top-0 left-0 h-dvh w-screen bg-[#080808]/95 text-white [color-scheme:dark]'
              : 'top-1/2 left-1/2 max-h-[88dvh] -translate-1/2 rounded-[24px] bg-popover text-popover-foreground shadow-(--dialog-shadow) max-[681px]:max-h-[90dvh] max-[681px]:w-[calc(100vw-24px)]',
            !fullscreen &&
              (size === 'compact'
                ? 'w-[min(460px,calc(100vw-32px))]'
                : 'w-[min(780px,calc(100vw-32px))]'),
            className,
          )}
          aria-describedby={undefined}
          finalFocus={finalFocus}
          onKeyDown={onKeyDown}
        >
          {hideHeader ? (
            <DialogPrimitive.Title className="sr-only">{title}</DialogPrimitive.Title>
          ) : (
            <DialogHeader
              title={title}
              description={description}
              closeLabel={closeLabel}
              closeDisabled={closeDisabled}
              headerBorder={headerBorder}
              size={size}
            />
          )}
          <div
            id="dialog-content"
            className={cn(
              fullscreen
                ? 'relative h-full w-full overflow-hidden'
                : 'min-h-0 flex-1 overflow-y-auto overscroll-contain',
              contentSpacingClass({ fullscreen, hideHeader, size, headerBorder }),
            )}
          >
            {children}
          </div>
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

type NativeCloseWatcher = EventTarget & { destroy: () => void };
type CloseWatcherConstructor = new () => NativeCloseWatcher;
type CloseWatcherWindow = Window & { CloseWatcher?: CloseWatcherConstructor };

function useVideoControlDismissal(
  dialog: HTMLDivElement | null,
  open: boolean,
  onOpenChange: (open: boolean) => void,
) {
  const close = useEffectEvent(() => onOpenChange(false));
  useEffect(() => {
    const browser = dialog?.ownerDocument.defaultView as CloseWatcherWindow | null | undefined;
    const CloseWatcher = browser?.CloseWatcher;
    return open && dialog && CloseWatcher
      ? watchVideoControls(dialog, CloseWatcher, () => close())
      : undefined;
  }, [open, dialog]);
}

function watchVideoControls(
  dialog: HTMLDivElement,
  CloseWatcher: CloseWatcherConstructor,
  close: () => void,
) {
  let watcher: NativeCloseWatcher | undefined;
  function stop() {
    watcher?.destroy();
    watcher = undefined;
  }
  function watch(target: EventTarget | null) {
    stop();
    if (
      !(target instanceof HTMLVideoElement) ||
      !target.controls ||
      target.closest('[role="dialog"]') !== dialog
    )
      return;
    watcher = new CloseWatcher();
    watcher.addEventListener('close', close, { once: true });
  }
  const focus = (event: FocusEvent) => watch(event.target);
  dialog.addEventListener('focusin', focus);
  dialog.addEventListener('focusout', stop);
  watch(dialog.ownerDocument.activeElement);
  return () => {
    stop();
    dialog.removeEventListener('focusin', focus);
    dialog.removeEventListener('focusout', stop);
  };
}
