'use client';

import { useEffect, useRef, useState } from 'react';
import type { PlaygroundExample, MediaKind } from './contract';

export function ShowcaseCardMedia({
  example,
  kind,
  active,
}: {
  example: PlaygroundExample;
  kind: MediaKind;
  active: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [visible, setVisible] = useState(false);
  const [dimensions, setDimensions] = useState({ width: example.width, height: example.height });
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    if (root.current) observer.observe(root.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const element = video.current;
    if (!element) return () => {};
    const pause = () => element.pause();
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    function preference() {
      if (motion.matches) pause();
    }
    function visibility() {
      if (document.hidden) pause();
    }
    if (active && visible && !document.hidden && !motion.matches)
      void element.play().catch(() => {});
    else pause();
    document.addEventListener('visibilitychange', visibility);
    motion.addEventListener('change', preference);
    return () => {
      pause();
      document.removeEventListener('visibilitychange', visibility);
      motion.removeEventListener('change', preference);
    };
  }, [active, visible]);
  const ratio =
    dimensions.width && dimensions.height
      ? `${dimensions.width} / ${dimensions.height}`
      : undefined;
  return (
    <div
      ref={root}
      className="relative min-h-24 overflow-hidden bg-black @min-[40rem]:max-h-24"
      style={{ aspectRatio: ratio }}
    >
      {kind === 'video' ? (
        <>
          {example.poster && (
            <img
              src={example.poster}
              alt=""
              loading="lazy"
              className="h-auto w-full"
              style={{ aspectRatio: ratio, objectFit: 'contain' }}
            />
          )}
          {visible && active && (
            <video
              ref={video}
              src={example.url}
              poster={example.poster}
              muted
              playsInline
              preload="none"
              aria-label={example.alt ?? example.title}
              onLoadedMetadata={(event) => {
                const element = event.currentTarget;
                if (element.videoWidth && element.videoHeight)
                  setDimensions({ width: element.videoWidth, height: element.videoHeight });
              }}
              className="absolute inset-0 h-full w-full object-contain"
            />
          )}
        </>
      ) : (
        example.url && (
          <img
            src={example.url}
            alt={example.alt ?? example.title}
            loading="lazy"
            width={example.width ?? undefined}
            height={example.height ?? undefined}
            className="h-auto w-full object-contain @min-[40rem]:h-24 @min-[40rem]:object-cover"
          />
        )
      )}
    </div>
  );
}
