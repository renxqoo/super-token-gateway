'use client';

import { Check, Copy } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { cn } from '../../lib/cn';
import { useTranslations } from '../../lib/i18n';
import { iconButton } from './fields';

export function CopyText({ text, showLabel = false }: { text: string; showLabel?: boolean }) {
  const t = useTranslations('playground');
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return (
    <span className="inline-flex items-center gap-1">
      <button
        type="button"
        className={cn(
          iconButton,
          showLabel &&
            'inline-flex items-center gap-1 px-1.5 text-xs text-white/70 hover:bg-white/10 hover:text-white',
        )}
        aria-label={t(copied ? 'copied' : 'copy')}
        onClick={() => {
          void Promise.resolve()
            .then(() => navigator.clipboard.writeText(text))
            .then(() => {
              if (mounted.current) {
                setCopied(true);
                setFailed(false);
              }
              return null;
            })
            .catch(() => {
              if (mounted.current) setFailed(true);
            });
        }}
      >
        {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
        {showLabel && t(copied ? 'copied' : 'copy')}
      </button>
      {failed && (
        <span role="status" className="text-xs">
          {t('copyFailed')}
        </span>
      )}
    </span>
  );
}
