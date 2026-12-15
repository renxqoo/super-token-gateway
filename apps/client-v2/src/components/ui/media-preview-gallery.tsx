'use client';

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { MediaLightbox } from './media-lightbox';
import type { MediaPreviewItem, MediaPreviewLabels } from './media-preview-types';

const Gallery = createContext<((id: string, trigger: HTMLButtonElement) => void) | null>(null);

export function useMediaPreviewGallery() {
  return useContext(Gallery);
}

export function MediaPreviewGallery({
  items,
  labels,
  locale,
  children,
  onSelect,
}: {
  items: readonly MediaPreviewItem[];
  labels: MediaPreviewLabels;
  locale?: string;
  children: ReactNode;
  onSelect?: (id: string) => void | (() => void);
}) {
  const [selected, setSelected] = useState<string>();
  const trigger = useRef<HTMLButtonElement | null>(null);
  const index = items.findIndex((item) => item.id === selected);
  if (selected && index < 0) setSelected(undefined);
  useEffect(() => {
    if (selected) return onSelect?.(selected);
  }, [selected, onSelect]);
  return (
    <Gallery
      value={(id, element) => {
        trigger.current = element;
        setSelected(id);
      }}
    >
      {children}
      <MediaLightbox
        items={items}
        index={index}
        open={index >= 0}
        onOpenChange={(open) => {
          if (!open) setSelected(undefined);
        }}
        onIndexChange={(next) => setSelected(items[next]?.id)}
        labels={labels}
        locale={locale}
        finalFocus={() => (trigger.current?.isConnected ? trigger.current : true)}
      />
    </Gallery>
  );
}
