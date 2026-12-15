'use client';
import { fetchPageApi } from '../../lib/page-language';
import { useState, useRef, useEffect } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '../../components/ui/button';

export function PreviewNotice() {
  const t = useTranslations('cmsModel');
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const [pending, setPending] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  async function exit() {
    if (pending) return;
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    try {
      const response = await fetchPageApi('/api/content-preview/exit', {
        method: 'POST',
        signal: controller.signal,
        credentials: 'same-origin',
        cache: 'no-store',
      });
      const value: unknown = await response.json();
      if (controller.signal.aborted) return;
      if (
        !response.ok ||
        !value ||
        typeof value !== 'object' ||
        !('exited' in value) ||
        value.exited !== true
      ) {
        setUnconfirmed(true);
        return;
      }
      const target = new URL(window.location.href);
      if (target.searchParams.get('preview') === 'home') {
        target.searchParams.delete('preview');
        window.location.replace(target.href);
      } else window.location.reload();
    } catch {
      if (!controller.signal.aborted) setUnconfirmed(true);
    } finally {
      if (!controller.signal.aborted) setPending(false);
      if (active.current === controller) active.current = null;
    }
  }
  return (
    <aside className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
      <p>{t('previewNotice')}</p>
      <Button
        variant="ghost"
        disabled={pending}
        onClick={() => {
          void exit();
        }}
      >
        {t('exitPreview')}
      </Button>
      {unconfirmed && (
        <p role="alert" className="w-full">
          {t('previewRevocationUnconfirmed')}
        </p>
      )}
    </aside>
  );
}
