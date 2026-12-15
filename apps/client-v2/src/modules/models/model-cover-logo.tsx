'use client';

import { useState } from 'react';
import type { PublishedModelAsset } from './published-model-contract';

export function ModelCoverLogo({ logo }: { logo: PublishedModelAsset }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (failedUrl === logo.url) return null;
  return (
    <span className="pointer-events-none absolute inset-0 grid place-items-center bg-media-overlay/30">
      <span className="grid aspect-square w-[22%] max-w-24 min-w-10 place-items-center rounded-[24%] bg-media-foreground p-[4%] shadow-(--card-shadow) ring-1 ring-media-foreground/40">
        <img
          src={logo.url}
          alt={logo.alt}
          loading="lazy"
          decoding="async"
          className="size-full rounded-[18%] object-contain"
          onError={() => setFailedUrl(logo.url)}
        />
      </span>
    </span>
  );
}
