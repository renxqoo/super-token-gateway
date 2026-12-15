'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from '../../lib/navigation';
import { useTranslations } from '../../lib/i18n';
import { useAuth } from '../auth';
import type { AnimationTarget } from './contract';
import {
  creationContinuationHref,
  useCreationContinuation,
  type CreationDraft,
} from './creation-continuation';
import type { Generation } from './media-request';
import { prepareReferenceImage } from './reference-images';
import { useStudioLabels } from './studio-labels';
import { initialVideoDraft } from './video-draft';

export function AnimateImage({ target, item }: { target: AnimationTarget; item: Generation }) {
  const memory = useCreationContinuation();
  const { user } = useAuth();
  const controller = useRef<AbortController | null>(null);
  const [status, setStatus] = useState<'idle' | 'pending' | 'failed'>('idle');
  const labels = useStudioLabels();
  const t = useTranslations('playground');
  const router = useRouter();
  useEffect(() => () => controller.current?.abort(), []);
  async function animate() {
    if (!user?.issuer || !memory || controller.current) return;
    const active = new AbortController();
    controller.current = active;
    const { signal } = active;
    const { model, capabilities } = target;
    setStatus('pending');
    try {
      const response = await fetch(item.url, { signal });
      if (!response.ok) throw new Error('unavailable');
      const blob = await response.blob();
      const file = await prepareReferenceImage(
        new File([blob], 'generation.png', { type: blob.type }),
        signal,
        {
          maxBytes: capabilities.referenceMaxBytes,
          maxDimension: capabilities.referenceMaxDimension,
        },
      );
      signal.throwIfAborted();
      const draft: CreationDraft = {
        model: { id: model.id, slug: model.slug, locale: model.locale },
        prompt: item.prompt,
        configuration: {
          kind: 'video',
          ...initialVideoDraft(model, capabilities),
          animate: true,
          first: [{ name: file.name, file }],
          last: [],
        },
      };
      const nonce = memory.begin(draft, { id: user.id, issuer: user.issuer }, 'animation');
      if (nonce) router.push(creationContinuationHref(draft, nonce));
      setStatus('idle');
    } catch {
      if (!signal.aborted) setStatus('failed');
    } finally {
      controller.current = null;
    }
  }
  if (!user?.issuer || !memory) return null;
  return (
    <>
      <button
        type="button"
        disabled={status === 'pending'}
        aria-busy={status === 'pending'}
        onClick={() => void animate()}
        className="rounded-full bg-secondary-container/50 px-3 py-1.5 font-semibold text-brand-secondary hover:bg-secondary-container disabled:opacity-60"
      >
        {labels('animate')}{' '}
        <span aria-hidden className="inline-block rtl:-scale-x-100">
          →
        </span>
      </button>
      {status === 'failed' && (
        <p role="alert" className="text-destructive">
          {t('historyAssetUnavailable')}
        </p>
      )}
    </>
  );
}
