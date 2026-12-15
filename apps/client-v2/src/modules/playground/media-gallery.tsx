'use client';

import type { ReactNode } from 'react';
import { MediaPreviewGallery } from '../../components/ui/media-preview-gallery';
import type { MediaPreviewItem } from '../../components/ui/media-preview-types';
import { useFormattingLocale, useTranslations } from '../../lib/i18n';
import type { MediaKind } from './contract';
import type { Generation } from './media-request';

export function MediaGallery({
  items,
  children,
  onSelect,
}: {
  items: readonly MediaPreviewItem[];
  children: ReactNode;
  onSelect?: (id: string) => void | (() => void);
}) {
  const t = useTranslations('playground');
  const locale = useFormattingLocale();
  return (
    <MediaPreviewGallery
      items={items}
      labels={{
        title: t('enlarge'),
        close: t('close'),
        loading: t('checking'),
        error: t('playbackFailed'),
      }}
      locale={locale}
      onSelect={onSelect}
    >
      {children}
    </MediaPreviewGallery>
  );
}

export function GeneratedMediaGallery({
  kind,
  items,
  children,
}: {
  kind: MediaKind;
  items: readonly Generation[];
  children: ReactNode;
}) {
  if (kind === 'audio') return children;
  const media = items.map((item) => ({ id: item.id, kind, src: item.url, alt: item.prompt }));
  return (
    <MediaGallery key={JSON.stringify(media.map(({ id, src }) => [id, src]))} items={media}>
      {children}
    </MediaGallery>
  );
}
