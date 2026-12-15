'use client';

import { useState } from 'react';
import { MediaPreview } from '../../components/ui/media-preview';
import { useFormattingLocale, useTranslations } from '../../lib/i18n';
import type { MediaKind } from './contract';

export function MediaAsset({
  kind,
  url,
  alt,
  poster,
  className,
  preview = false,
  previewId,
  previewLabel,
}: {
  kind: MediaKind;
  url: string;
  alt: string;
  poster?: string;
  className?: string;
  preview?: boolean;
  previewId?: string;
  previewLabel?: string;
}) {
  const t = useTranslations('playground');
  const locale = useFormattingLocale();
  if (kind === 'audio') return <AudioAsset key={url} url={url} alt={alt} />;
  return (
    <MediaPreview
      kind={kind}
      src={url}
      alt={alt}
      poster={poster}
      className={className}
      preview={preview}
      previewId={previewId}
      locale={locale}
      loadingLabel={t('checking')}
      errorLabel={t('playbackFailed')}
      previewLabel={previewLabel ?? t('enlarge')}
      closeLabel={t('close')}
    />
  );
}

function AudioAsset({ url, alt }: { url: string; alt: string }) {
  const t = useTranslations('playground');
  const [failed, setFailed] = useState(false);
  return (
    <>
      <audio
        src={url}
        aria-label={alt}
        controls
        preload="none"
        className="w-full p-2"
        onError={() => setFailed(true)}
      />
      {failed && (
        <p role="status" className="p-2 text-xs text-red-200">
          {t('playbackFailed')}
        </p>
      )}
    </>
  );
}
