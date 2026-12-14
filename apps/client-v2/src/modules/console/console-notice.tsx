'use client';

import { useEffect, useId, useRef, type ReactNode } from 'react';
import { useToast } from '../../components/ui/toast';
import { useTranslations } from '../../lib/i18n';
import type { AuthError } from '../auth';

export function ConsoleNotice({
  title,
  type = 'error',
  onRetry,
  event,
  description,
  action,
  onDismiss,
  timeout,
}: {
  title: string;
  type?: 'error' | 'success' | 'warning' | 'info';
  onRetry?: () => void;
  event?: unknown;
  description?: ReactNode;
  action?: { label: string; onClick?: () => void };
  onDismiss?: () => void;
  timeout?: number;
}) {
  const id = useId();
  const { add, close } = useToast();
  const t = useTranslations('auth');
  const callbacks = useRef({ onRetry, action, onDismiss, event });
  useEffect(() => {
    callbacks.current = { onRetry, action, onDismiss, event };
  }, [onRetry, action, onDismiss, event]);
  const label = action?.label ?? (onRetry ? t('retry') : null);
  useEffect(() => {
    let active = true;
    add({
      id,
      title,
      type,
      description,
      timeout,
      onClose: () => {
        if (active) callbacks.current.onDismiss?.();
      },
      ...(label
        ? {
            actionProps: {
              children: label,
              onClick: () => {
                if (!active || callbacks.current.event !== event) return;
                close(id);
                (callbacks.current.action?.onClick ?? callbacks.current.onRetry)?.();
              },
            },
          }
        : {}),
    });
    return () => {
      active = false;
      close(id);
    };
  }, [add, close, id, title, type, label, event, description, timeout]);
  return null;
}

export function ConsoleResourceError({
  error,
  onRetry,
  timeout,
}: {
  error: AuthError | null;
  onRetry?: () => void;
  timeout?: number;
}) {
  const t = useTranslations('auth');
  if (!error) return null;
  const message = error.kind === 'business' ? error.message?.trim().slice(0, 1024) : undefined;
  return (
    <ConsoleNotice
      title={message?.length ? message : t(`errors.${error.kind}`)}
      onRetry={onRetry}
      event={error}
      timeout={timeout}
    />
  );
}
