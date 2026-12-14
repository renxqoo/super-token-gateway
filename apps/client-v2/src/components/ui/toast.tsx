'use client';

import { Toast as ToastPrimitive } from '@base-ui/react/toast';
import { useEffect } from 'react';
import { cn } from '../../lib/cn';
import { useLocaleSwitch, useTranslations } from '../../lib/i18n';
import { Button } from './button';
import { Icon } from './icon';

export const toast = ToastPrimitive.createToastManager();
export const useToast = ToastPrimitive.useToastManager;

function ToastList({ closeLabel }: { closeLabel: string }) {
  const { toasts } = ToastPrimitive.useToastManager();
  return toasts.map((item) => (
    <ToastPrimitive.Root
      key={item.id}
      toast={item}
      data-slot="toast"
      role={item.type === 'error' ? 'alert' : 'status'}
      aria-modal={undefined}
      swipeDirection={['down', 'left', 'right']}
      className="group/toast pointer-events-auto absolute end-0 bottom-0 z-[calc(1000-var(--toast-index))] h-(--height) w-full origin-bottom rounded-xl border bg-popover text-popover-foreground shadow-lg outline-none [--gap:0.75rem] [--height:var(--toast-frontmost-height,var(--toast-height))] [--offset-y:calc(var(--toast-offset-y)*-1+var(--toast-index)*var(--gap)*-1+var(--toast-swipe-movement-y))] [--scale:calc(max(0,1-var(--toast-index)*0.1))] [transform:translateX(var(--toast-swipe-movement-x))_translateY(calc(var(--toast-swipe-movement-y)-var(--toast-index)*0.75rem-(1-var(--scale))*var(--height)))_scale(var(--scale))] transition-[transform,opacity,height] duration-300 ease-out after:absolute after:top-full after:start-0 after:h-[calc(var(--gap)+1px)] after:w-full focus-visible:outline-2 focus-visible:outline-offset-2 data-ending-style:translate-y-[150%] data-ending-style:opacity-0 data-expanded:h-(--toast-height) data-expanded:[transform:translateX(var(--toast-swipe-movement-x))_translateY(var(--offset-y))] data-limited:pointer-events-none data-limited:opacity-0 data-starting-style:translate-y-[150%] data-starting-style:opacity-0 motion-reduce:transition-none"
    >
      <ToastPrimitive.Content
        data-slot="toast-content"
        className="flex h-full items-center gap-3 overflow-hidden px-4 py-3 transition-opacity data-behind:opacity-0 data-expanded:opacity-100 motion-reduce:transition-none"
      >
        <ToastIcon type={item.type} />
        <div className="flex min-w-0 flex-1 flex-col gap-1 [overflow-wrap:anywhere]">
          <ToastPrimitive.Title data-slot="toast-title" className="text-sm font-medium" />
          {item.description && (
            <ToastPrimitive.Description
              data-slot="toast-description"
              className="text-sm text-muted-foreground"
            />
          )}
        </div>
        {item.actionProps && (
          <ToastPrimitive.Action
            render={<Button variant="outline" className="min-h-8 px-3 py-1 text-xs" />}
          />
        )}
        <ToastPrimitive.Close
          data-slot="toast-close"
          aria-label={closeLabel}
          render={<Button variant="ghost" size="icon" />}
          className="-me-1 size-8 min-h-8 shrink-0 rounded-lg text-muted-foreground"
        >
          <Icon name="x" className="[&_svg]:size-4" />
        </ToastPrimitive.Close>
      </ToastPrimitive.Content>
    </ToastPrimitive.Root>
  ));
}

function ToastIcon({ type }: { type?: string }) {
  const variants = {
    success: { name: 'check-circle', color: 'text-success' },
    error: { name: 'x-circle', color: 'text-destructive' },
    warning: { name: 'alert-triangle', color: 'text-warning' },
  } as const;
  if (type !== 'success' && type !== 'error' && type !== 'warning')
    return <Icon name="activity" className="mt-0.5 [&_svg]:size-4" />;
  const { name, color } = variants[type];
  return <Icon name={name} className={cn('mt-0.5 [&_svg]:size-4', color)} />;
}

export function Toaster({ children, ...props }: ToastPrimitive.Provider.Props) {
  const t = useTranslations('site');
  const { error } = useLocaleSwitch();
  useEffect(() => {
    if (error)
      toast.add({ id: 'language-load-error', title: t('languageLoadError'), type: 'error' });
    else toast.close('language-load-error');
  }, [error, t]);
  return (
    <ToastPrimitive.Provider toastManager={toast} {...props}>
      {children}
      <ToastPrimitive.Portal>
        <ToastPrimitive.Viewport
          data-slot="toast-viewport"
          aria-label={t('notifications')}
          className="pointer-events-none fixed inset-x-4 bottom-4 z-1000 mx-auto w-auto max-w-sm outline-none sm:start-auto sm:end-4 sm:mx-0 sm:w-full"
        >
          <ToastList closeLabel={t('dismissNotification')} />
        </ToastPrimitive.Viewport>
      </ToastPrimitive.Portal>
    </ToastPrimitive.Provider>
  );
}
