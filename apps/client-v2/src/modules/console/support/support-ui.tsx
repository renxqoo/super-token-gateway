'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  CheckIcon,
  CopyIcon,
  MessageSquareIcon,
  ReceiptIcon,
  SparklesIcon,
  UserRoundIcon,
} from 'lucide-react';
import { Card } from '../../../components/ui/card';
import { toast } from '../../../components/ui/toast';
import { cn } from '../../../lib/cn';
import { copyText } from '../../../lib/copy-text';
import { type useFormatter, useTranslations } from '../../../lib/i18n';
import type { SupportStatus, SupportType } from './support-contract';

const STATUS_STYLES: Record<SupportStatus, { pill: string; dot: string }> = {
  open: {
    pill: 'bg-secondary-container/70 text-on-secondary-container',
    dot: 'bg-brand-secondary',
  },
  in_progress: {
    pill: 'bg-tertiary-container/30 text-on-tertiary-container dark:bg-amber-500/15 dark:text-amber-300',
    dot: 'bg-amber-500',
  },
  resolved: {
    pill: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300',
    dot: 'bg-emerald-500',
  },
  closed: {
    pill: 'bg-surface-container text-on-surface-variant',
    dot: 'bg-outline',
  },
};

export function shortSupportId(id: string) {
  return `#${id.slice(0, 8)}`;
}

export function formatSupportBytes(bytes: number, format: ReturnType<typeof useFormatter>) {
  if (bytes >= 1024 * 1024)
    return `${format.number(bytes / (1024 * 1024), { maximumFractionDigits: 1 })} MB`;
  return `${format.number(Math.max(0.1, bytes / 1024), { maximumFractionDigits: 1 })} KB`;
}

export function SupportStatusBadge({
  status,
  className,
}: {
  status: SupportStatus;
  className?: string;
}) {
  const t = useTranslations('support');
  const tone = STATUS_STYLES[status];
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium whitespace-nowrap',
        tone.pill,
        className,
      )}
    >
      <span aria-hidden="true" className={cn('size-1.5 rounded-full', tone.dot)} />
      {t(`statuses.${status}`)}
    </span>
  );
}

function SupportTypeIcon({ type }: { type: SupportType }) {
  if (type === 'generation') return <SparklesIcon aria-hidden="true" className="size-3" />;
  if (type === 'billing') return <ReceiptIcon aria-hidden="true" className="size-3" />;
  if (type === 'account') return <UserRoundIcon aria-hidden="true" className="size-3" />;
  return <MessageSquareIcon aria-hidden="true" className="size-3" />;
}

export function SupportTypeBadge({ type, className }: { type: SupportType; className?: string }) {
  const t = useTranslations('support');
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1.5 rounded-full bg-surface-subtle px-2.5 py-0.5 text-xs font-medium text-muted-foreground whitespace-nowrap',
        className,
      )}
    >
      <SupportTypeIcon type={type} />
      {t(`types.${type}`)}
    </span>
  );
}

interface SupportCopyProps {
  value: string;
  display?: string;
  label?: string;
  className?: string;
}

export function SupportCopyButton(props: SupportCopyProps) {
  return <CopySupportValue key={props.value} {...props} />;
}

function CopySupportValue({ value, display, label, className }: SupportCopyProps) {
  const teams = useTranslations('teams');
  const [copied, setCopied] = useState(false);
  const lifetime = useRef<AbortSignal | null>(null);
  const timer = useRef<number | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller.signal;
    return () => {
      controller.abort();
      if (timer.current !== null) window.clearTimeout(timer.current);
    };
  }, []);
  async function copy() {
    const signal = lifetime.current;
    if (!signal || signal.aborted) return;
    const success = await copyText(value);
    if (signal.aborted) return;
    if (!success) {
      toast.add({ title: teams('copyFailed'), type: 'error' });
      return;
    }
    setCopied(true);
    toast.add({ title: teams('copied'), type: 'success' });
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), 1800);
  }
  return (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        void copy();
      }}
      aria-label={label ? `${teams('copy')}: ${label}` : `${teams('copy')}: ${value}`}
      title={value}
      className={cn(
        'inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-md border border-border/70 bg-secondary/60 px-2 py-0.5 font-code text-xs text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring',
        className,
      )}
    >
      <bdi className="truncate">{display ?? value}</bdi>
      {copied ? (
        <CheckIcon aria-hidden="true" className="size-3 shrink-0 text-success" />
      ) : (
        <CopyIcon aria-hidden="true" className="size-3 shrink-0" />
      )}
    </button>
  );
}

export function SupportStatePanel({
  icon,
  title,
  description,
  role,
  tone = 'default',
  actions,
}: {
  icon: ReactNode;
  title: string;
  description?: string;
  role?: 'status' | 'alert';
  tone?: 'default' | 'warning' | 'destructive';
  actions?: ReactNode;
}) {
  return (
    <Card
      role={role}
      className={cn(
        'ambient-card flex flex-col items-center justify-center gap-3 rounded-[24px] border-0 px-6 py-12 text-center',
        tone === 'warning' && 'bg-amber-50/70 dark:bg-amber-500/10',
        tone === 'destructive' && 'bg-destructive/5',
      )}
    >
      <div className="grid size-11 place-items-center rounded-full border border-border bg-surface-subtle text-muted-foreground">
        {icon}
      </div>
      <div className="max-w-md space-y-1">
        <p className="text-sm font-medium text-foreground">{title}</p>
        {description && <p className="text-xs leading-5 text-muted-foreground">{description}</p>}
      </div>
      {actions && (
        <div className="mt-1 flex flex-wrap items-center justify-center gap-2.5">{actions}</div>
      )}
    </Card>
  );
}
