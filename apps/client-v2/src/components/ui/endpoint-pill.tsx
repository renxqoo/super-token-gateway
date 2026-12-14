'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { copyText } from '../../lib/copy-text';
import { cn } from '../../lib/cn';

export function EndpointPill({
  endpoint,
  copyValue,
  prefix,
  copiedLabel = 'Copied!',
  variant = 'surface',
  className,
}: {
  endpoint: string;
  copyValue: string;
  prefix?: string;
  copiedLabel?: string;
  variant?: 'surface' | 'tonal' | 'dark';
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  async function handleCopy() {
    const ok = await copyText(copyValue);
    if (!ok || !mounted.current) return;
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (mounted.current) setCopied(false);
    }, 1600);
  }

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      className={cn(
        'inline-flex items-center gap-2 rounded-full px-3 py-1.5 font-mono-tabular text-[12px] font-medium transition-all',
        variant === 'surface' &&
          'bg-white text-[#0B0E14] ring-1 ring-slate-200 hover:ring-slate-300 dark:bg-surface-low dark:text-foreground dark:ring-white/15',
        variant === 'tonal' && 'bg-surface-low text-foreground hover:bg-surface-container',
        variant === 'dark' &&
          'bg-white/[0.08] text-white/90 backdrop-blur-md hover:bg-white/[0.15]',
        className,
      )}
    >
      {prefix && (
        <span className={cn(variant === 'dark' ? 'text-white/60' : 'text-on-surface-variant')}>
          {prefix}
        </span>
      )}
      <span>{copied ? copiedLabel : endpoint}</span>
      {copied ? (
        <Check className="size-3.5 text-savings-bright" aria-hidden="true" />
      ) : (
        <Copy className="size-3.5 opacity-70" aria-hidden="true" />
      )}
    </button>
  );
}
