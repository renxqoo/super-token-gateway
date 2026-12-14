'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, CheckCircle2, Copy, Shield } from 'lucide-react';
import { Dialog } from '../../../components/ui/dialog';
import { Button } from '../../../components/ui/button';
import { Icon } from '../../../components/ui/icon';
import { toast } from '../../../components/ui/toast';
import { copyText } from '../../../lib/copy-text';
import { getDocumentationHref } from '../../../lib/documentation';
import { useLocale, useTranslations } from '../../../lib/i18n';
import { useConsolePageMessages } from '../index';
import type { CreatedKeySummary } from './core-create-key-dialog';

function SecretMetadataStrip({
  metadata,
  copy,
}: {
  metadata: CreatedKeySummary;
  copy: ReturnType<typeof useConsolePageMessages>['keys'];
}) {
  return (
    <div className="my-5 grid grid-cols-3 gap-3 rounded-2xl bg-surface-low p-4">
      <div className="min-w-0">
        <div className="text-[11px] font-medium text-on-surface-variant">{copy.metaKeyName}</div>
        <div className="mt-0.5 truncate text-[13px] font-semibold text-foreground">
          {metadata.name}
        </div>
      </div>
      <div className="min-w-0">
        <div className="text-[11px] font-medium text-on-surface-variant">
          {copy.metaTotalBudget}
        </div>
        <div className="font-mono-tabular mt-0.5 truncate text-[13px] font-bold text-foreground">
          {metadata.budgetText}
        </div>
      </div>
      <div className="min-w-0">
        <div className="text-[11px] font-medium text-on-surface-variant">
          {copy.metaScopeExpiry}
        </div>
        <div className="mt-0.5 truncate text-[13px] font-medium text-foreground">
          {metadata.scopeExpiryText}
        </div>
      </div>
    </div>
  );
}

export function NewKeySecret({
  secret,
  metadata,
  onClose,
}: {
  secret: string;
  metadata?: CreatedKeySummary;
  onClose: () => void;
}) {
  const t = useTranslations('console.keyPage');
  const locale = useLocale();
  const copy = useConsolePageMessages().keys;
  const [copiedState, setCopiedState] = useState(false);
  const copying = useRef({ active: false, revision: 0 });
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const { current } = copying;
    current.active = true;
    return () => {
      current.active = false;
      current.revision++;
      if (resetTimer.current) clearTimeout(resetTimer.current);
    };
  }, []);

  function close() {
    copying.current.revision++;
    onClose();
  }

  async function handleCopy() {
    const revision = ++copying.current.revision;
    const ok = await copyText(secret);
    if (copying.current.active && copying.current.revision === revision) {
      if (ok) {
        setCopiedState(true);
        if (resetTimer.current) clearTimeout(resetTimer.current);
        resetTimer.current = setTimeout(() => setCopiedState(false), 1800);
      }
      toast.add({
        title: t(ok ? 'copied' : 'copyFailure'),
        type: ok ? 'success' : 'error',
      });
    }
  }

  return (
    <Dialog
      title={t('secretTitle')}
      closeLabel={t('close')}
      hideHeader
      className="w-[min(520px,calc(100vw-32px))]"
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <div className="mb-4 flex items-center justify-between gap-3">
        <div className="inline-flex items-center gap-1.5 rounded-full bg-secondary-container/60 px-3 py-1 text-xs font-bold text-on-secondary-container">
          <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
          <span>{copy.secretBadge}</span>
        </div>
        <button
          type="button"
          aria-label={t('close')}
          onClick={close}
          className="inline-flex size-8 items-center justify-center rounded-full bg-surface-low text-on-surface-variant transition-colors hover:bg-surface-container hover:text-foreground"
        >
          <Icon name="x" className="[&_svg]:size-4" />
        </button>
      </div>

      <div>
        <h2 className="text-[22px] leading-snug font-bold tracking-tight text-foreground">
          {copy.secretHeading}
        </h2>
        <p className="mt-1.5 text-sm leading-relaxed text-on-surface-variant">
          {t('secretDescription')}
        </p>
      </div>

      {metadata && <SecretMetadataStrip metadata={metadata} copy={copy} />}

      <div className="my-4 rounded-2xl bg-[#0C0F10] dark:bg-code-surface p-4 text-white dark:ring-1 dark:ring-white/10">
        <div className="font-mono-tabular text-[11px] tracking-wider text-[#9B9D9F] uppercase">
          {copy.secretBoxLabel}
        </div>
        <div className="mt-1.5 flex items-center justify-between gap-3">
          <code
            dir="ltr"
            className="font-mono-tabular min-w-0 flex-1 text-[13.5px] font-medium break-all text-white select-all"
          >
            {secret}
          </code>
          <Button
            type="button"
            onClick={() => void handleCopy()}
            aria-label={t('copy')}
            className="h-8.5 shrink-0 rounded-full bg-white px-3.5 text-xs font-semibold whitespace-nowrap text-[#0C0F10] hover:bg-white/90"
          >
            {copiedState ? (
              <Check className="size-3.5 text-emerald-600" aria-hidden="true" />
            ) : (
              <Copy className="size-3.5" aria-hidden="true" />
            )}
            <span>{copiedState ? copy.copiedKey : t('copy')}</span>
          </Button>
        </div>
      </div>

      <div className="mb-6 flex items-start gap-2.5 rounded-xl bg-tertiary-container/15 dark:bg-warning-surface px-4 py-3">
        <Shield
          className="mt-0.5 size-4 shrink-0 text-tertiary dark:text-warning"
          aria-hidden="true"
        />
        <p className="text-[12.5px] leading-snug text-on-tertiary-container dark:text-warning">
          {t('securityTitle')} {t('securityDescription')}
        </p>
      </div>

      <div className="flex items-center justify-between gap-3 border-t border-surface-high pt-4">
        <a
          href={getDocumentationHref(locale)}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-sm font-medium text-brand-secondary hover:underline"
        >
          <span>{copy.readQuickstart}</span>
          <Icon name="arrow-up-right" className="[&_svg]:size-3.5" />
        </a>
        <Button
          type="button"
          onClick={close}
          className="h-11 rounded-full bg-inverse-surface px-6 text-sm font-semibold text-surface-lowest hover:opacity-90"
        >
          {t('done')}
        </Button>
      </div>
    </Dialog>
  );
}
