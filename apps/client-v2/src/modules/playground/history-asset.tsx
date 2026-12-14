'use client';

import { useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { MediaLoading } from '../../components/ui/media-loading';
import { useTranslations } from '../../lib/i18n';
import { CopyText } from './copy-text';
import { HistoryReadError } from './history-client';
import { HistoryMediaContext } from './history-media-provider';
import { createHistoryMediaResource, historyMediaSource } from './history-media-resource';
import type { HistoryAsset, HistoryScope } from './history-contract';
import { MediaAsset } from './media-asset';

interface Props {
  scope: HistoryScope;
  generationId: string;
  asset: HistoryAsset;
  alt?: string;
  compact?: boolean;
}

export function HistoryAssetView(props: Props) {
  const { scope, generationId, asset } = props;
  return <HistoryAssetContent key={JSON.stringify([scope, generationId, asset])} {...props} />;
}

function HistoryAssetContent({ alt, compact = false, ...props }: Props) {
  const t = useTranslations('playground');
  const [{ scope, generationId, asset }] = useState(props);
  const root = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const shared = useContext(HistoryMediaContext);
  const [local] = useState(() => createHistoryMediaResource(scope));
  const resource = shared ?? local;
  const [source] = useState(() => historyMediaSource(generationId, asset));
  const content = useSyncExternalStore(
    resource.subscribe,
    () => resource.getState(source),
    () => resource.getState(source),
  );
  const { error } = content;
  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '200px' },
    );
    if (root.current) observer.observe(root.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => (visible ? resource.acquire(source) : undefined), [visible, resource, source]);
  const expired =
    asset.availability === 'expired' || (error instanceof HistoryReadError && error.status === 410);
  const pending = !error && asset.availability === 'pending';
  const unavailable = !pending && (Boolean(error) || asset.availability !== 'available');
  const { kind } = source;
  const mediaClass = compact ? 'h-36' : undefined;
  let preview;
  if (unavailable) {
    preview = (
      <p role="status" className="text-xs">
        {t(expired ? 'historyExpired' : 'historyAssetUnavailable')}
      </p>
    );
  } else if (content.phase !== 'ready' || !content.url) {
    preview = (
      <MediaLoading
        label={t(pending ? 'generating' : 'checking')}
        className={historyLoadingClass(kind, compact)}
      />
    );
  } else {
    preview = (
      <HistoryAssetMedia
        asset={asset}
        content={{ url: content.url, text: content.text }}
        previewId={source.id}
        alt={alt ?? asset.key}
        className={mediaClass}
      />
    );
  }
  return (
    <div ref={root} className="grid min-w-0 gap-2">
      {preview}
    </div>
  );
}

function HistoryAssetMedia({
  asset,
  content,
  alt,
  className,
  previewId,
}: {
  asset: HistoryAsset;
  content: { url: string; text?: string };
  alt: string;
  className?: string;
  previewId: string;
}) {
  const t = useTranslations('playground');
  const { kind } = historyMediaSource('', asset);
  return (
    <>
      {content.text === undefined && kind !== 'text' ? (
        <MediaAsset
          kind={kind}
          url={content.url}
          alt={alt}
          className={className}
          preview={kind !== 'audio'}
          previewId={previewId}
        />
      ) : (
        <div>
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap wrap-anywhere">
            {content.text}
          </pre>
          <CopyText text={content.text ?? ''} />
        </div>
      )}
      <a
        href={content.url}
        download={`oneaster-${asset.key}.${asset.mime_type.split('/')[1] ?? 'bin'}`}
        className="justify-self-start text-xs underline focus-visible:outline-2"
      >
        {t('download')}
      </a>
    </>
  );
}

function historyLoadingClass(
  kind: ReturnType<typeof historyMediaSource>['kind'],
  compact: boolean,
) {
  if (kind === 'audio' || kind === 'text') return 'h-14 aspect-auto';
  return `${kind === 'video' ? 'aspect-video' : ''} ${compact ? 'h-36' : ''}`;
}
