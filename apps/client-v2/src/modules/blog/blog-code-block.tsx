'use client';

import { Check, Copy } from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import {
  HighlightedCode,
  codeBlockThemePalette,
  type CodeBlockTheme,
} from '../../components/content';
import { cn } from '../../lib/cn';
import { useTranslations } from '../../lib/i18n';

function copyStatusLabel(
  status: 'idle' | 'copied' | 'failed',
  t: ReturnType<typeof useTranslations>,
) {
  if (status === 'copied') return t('copiedCode');
  if (status === 'failed') return t('copyCodeFailed');
  return t('copyCode');
}

export function BlogCodeBlock({
  code,
  language,
  theme,
}: {
  code: string;
  language?: string;
  theme?: CodeBlockTheme;
}) {
  const t = useTranslations('blogPage');
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timerRef = useRef<number | null>(null);
  const generationRef = useRef(0);

  useEffect(
    () => () => {
      generationRef.current += 1;
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  async function handleCopy() {
    const token = ++generationRef.current;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    try {
      await navigator.clipboard.writeText(code);
      if (generationRef.current !== token) return;
      setStatus('copied');
    } catch {
      if (generationRef.current !== token) return;
      setStatus('failed');
    }
    timerRef.current = window.setTimeout(() => {
      if (generationRef.current === token) setStatus('idle');
    }, 2000);
  }

  const label = copyStatusLabel(status, t);
  const palette = codeBlockThemePalette(theme);
  const containerStyle: CSSProperties | undefined = palette
    ? {
        backgroundColor: palette.bg,
        color: palette.fg,
        borderColor: palette.border,
        colorScheme: palette.mode,
      }
    : undefined;
  const headerStyle: CSSProperties | undefined = palette
    ? {
        backgroundColor: palette.headerBg,
        color: palette.headerFg,
        borderColor: palette.border,
      }
    : undefined;
  const buttonStyle: CSSProperties | undefined = palette
    ? {
        backgroundColor: palette.bg,
        color: palette.fg,
        borderColor: palette.border,
      }
    : undefined;

  return (
    <div
      dir="ltr"
      role="region"
      data-code-theme={theme ?? 'default'}
      aria-label={language ? `${language} ${t('codeBlockLabel')}` : t('codeBlockLabel')}
      style={containerStyle}
      className={cn(
        'my-6 overflow-hidden rounded-2xl text-left',
        palette
          ? 'border'
          : 'bg-code-surface p-5 text-[#E2E8F0] shadow-[0_12px_32px_rgba(11,13,18,0.14)] sm:p-6',
      )}
    >
      <div
        style={headerStyle}
        className={cn(
          'flex items-center justify-between gap-3 border-b',
          palette ? 'px-5 py-3' : 'mb-4 border-white/10 pb-3 text-slate-400',
        )}
      >
        <span
          className={cn(
            'font-mono-tabular text-xs font-semibold tracking-wider',
            !palette && 'border-b-2 border-[#F59E0B] pb-1 text-white',
          )}
        >
          {language ?? t('codeBlockLabel')}
        </span>
        <button
          type="button"
          onClick={() => {
            void handleCopy();
          }}
          style={buttonStyle}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
            palette ? 'border hover:opacity-85' : 'bg-white/10 text-white hover:bg-white/15',
          )}
        >
          {status === 'copied' ? (
            <Check aria-hidden="true" className="size-3.5 text-emerald-400" />
          ) : (
            <Copy
              aria-hidden="true"
              className="size-3.5"
              style={palette ? { color: palette.headerFg } : undefined}
            />
          )}
          <span aria-live="polite">{label}</span>
        </button>
      </div>
      <pre
        className={cn(
          'font-mono-tabular overflow-x-auto text-[13px] leading-[1.7]',
          palette && 'p-5 sm:px-6',
        )}
      >
        <code>
          <HighlightedCode code={code} language={language} theme={theme} />
        </code>
      </pre>
    </div>
  );
}
