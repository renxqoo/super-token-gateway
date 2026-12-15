'use client';

import { useRef, useState, useSyncExternalStore } from 'react';
import { Maximize2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Dialog } from '../../components/ui/dialog';
import { cn } from '../../lib/cn';
import { HomeUiProvider } from '../home';
import type { ModelExample } from '../model-content';
import { safeContentUrl } from './content-utils';
import { AudioPreview } from '../../components/ui/audio-preview';
import { FeaturedVideo } from './featured-video';

function subscribeToHydration() {
  return () => {};
}

const outputClasses = {
  card: 'max-h-96 p-5',
  detail: 'max-h-40 rounded-lg bg-background p-3',
};

export function ExampleMedia({
  example,
  presentation = 'card',
}: {
  example: ModelExample;
  presentation?: 'card' | 'detail';
}) {
  const t = useTranslations('cmsModel');
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const url = safeContentUrl(example.mediaUrl) ?? undefined;
  const poster = safeContentUrl(example.posterUrl) ?? undefined;
  const label = example.alt?.trim() ? example.alt : example.title;
  const handleError = () => setFailedUrl(url ?? null);
  const showText = example.mediaType === 'text' && !!example.outputText;
  const showMedia = !!url && failedUrl !== url && !['none', 'text'].includes(example.mediaType);
  return (
    <figure
      className={cn(
        'min-w-0',
        presentation === 'card' && 'overflow-hidden rounded-xl border bg-surface-subtle',
      )}
    >
      {showMedia && (
        <ExampleVisual
          example={example}
          presentation={presentation}
          url={url}
          poster={poster}
          label={label}
          onError={handleError}
        />
      )}
      {showText && (
        <pre
          role="region"
          aria-label={t('exampleOutput')}
          tabIndex={0}
          className={cn(
            'overflow-auto whitespace-pre-wrap font-code text-sm leading-6 wrap-anywhere focus-visible:outline-2 focus-visible:outline-ring',
            outputClasses[presentation],
          )}
        >
          <code>{example.outputText}</code>
        </pre>
      )}
      {!showMedia && !showText && (
        <p className="px-5 py-8 text-sm leading-6 text-muted-foreground">
          {t(failedUrl ? 'mediaUnavailable' : 'noMedia')}
        </p>
      )}
      <ExampleProvenance example={example} presentation={presentation} poster={poster} />
    </figure>
  );
}

function ExampleAudioPreview({ url, title }: { url: string; title: string }) {
  const t = useTranslations();
  const controls = useTranslations('workspace');
  return (
    <AudioPreview
      url={url}
      title={title}
      labels={{
        audio: t('catalog.publishedCategories.audio'),
        play: controls('play'),
        pause: controls('pause'),
        position: controls('position'),
        volume: controls('volume'),
        failed: t('cmsModel.mediaUnavailable'),
      }}
    />
  );
}

function ExampleVisual({
  example,
  presentation,
  url,
  poster,
  label,
  onError,
}: {
  example: ModelExample;
  presentation: 'card' | 'detail';
  url: string;
  poster?: string;
  label: string;
  onError: () => void;
}) {
  if (presentation !== 'card' && example.mediaType === 'image')
    return (
      <ExpandableExampleImage url={url} label={label} title={example.title} onError={onError} />
    );
  if (presentation === 'detail' && example.mediaType === 'audio')
    return <ExampleAudioPreview key={url} url={url} title={label} />;
  if (presentation === 'detail' && example.mediaType === 'video')
    return (
      <HomeUiProvider>
        <FeaturedVideo key={url} url={url} poster={poster} label={label} onError={onError} />
      </HomeUiProvider>
    );
  return (
    <MediaContent
      type={example.mediaType}
      url={url}
      poster={poster}
      label={label}
      handleError={onError}
    />
  );
}

function ExpandableExampleImage({
  url,
  label,
  title,
  onError,
}: {
  url: string;
  label: string;
  title: string;
  onError: () => void;
}) {
  const t = useTranslations('mediaStudio.imageWorkspace');
  const demo = useTranslations('demo');
  const ready = useSyncExternalStore(
    subscribeToHydration,
    () => true,
    () => false,
  );
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <div className="relative overflow-hidden rounded-[8px] bg-card">
      <img
        src={url}
        alt={label}
        loading="lazy"
        className="block aspect-[16/10] w-full object-contain"
        onError={onError}
      />
      {ready && (
        <button
          ref={trigger}
          type="button"
          aria-haspopup="dialog"
          aria-label={t('enlarge')}
          className="absolute end-3 bottom-3 grid size-[41px] place-items-center rounded-[8px] border border-white/30 bg-black/65 text-white backdrop-blur-md hover:bg-black/80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          onClick={() => setOpen(true)}
        >
          <Maximize2 aria-hidden="true" className="size-4" />
        </button>
      )}
      <Dialog
        title={title}
        closeLabel={demo('titles.close')}
        open={open}
        onOpenChange={setOpen}
        finalFocus={trigger}
      >
        <img src={url} alt={label} className="mx-auto max-h-[66dvh] w-auto object-contain" />
      </Dialog>
    </div>
  );
}

function MediaContent({
  type,
  url,
  poster,
  label,
  handleError,
}: {
  type: ModelExample['mediaType'];
  url?: string;
  poster?: string;
  label: string;
  handleError: () => void;
}) {
  return (
    <>
      {type === 'image' && (
        <img
          src={url}
          alt={label}
          loading="lazy"
          className="aspect-video w-full object-contain"
          onError={handleError}
        />
      )}
      {type === 'video' && (
        <video
          src={url}
          poster={poster}
          controls
          playsInline
          preload="none"
          aria-label={label}
          className="aspect-video w-full"
          onError={handleError}
        />
      )}
      {type === 'audio' && (
        <AudioExample url={url} poster={poster} label={label} onError={handleError} />
      )}
    </>
  );
}

function AudioExample({
  url,
  poster,
  label,
  onError,
}: {
  url?: string;
  poster?: string;
  label: string;
  onError: () => void;
}) {
  return (
    <div>
      {poster && (
        <img src={poster} alt="" loading="lazy" className="aspect-video w-full object-cover" />
      )}
      <div className="p-5">
        <audio
          src={url}
          controls
          preload="none"
          aria-label={label}
          className="w-full"
          onError={onError}
        />
      </div>
    </div>
  );
}

function ExampleProvenance({
  example,
  presentation,
  poster,
}: {
  example: ModelExample;
  presentation: 'card' | 'detail';
  poster?: string;
}) {
  const t = useTranslations('cmsModel');
  const { provenance } = example;
  const source = safeContentUrl(provenance?.sourceUrl);
  const audio = presentation === 'detail' && example.mediaType === 'audio';
  let label = 'exampleAsset';
  if (provenance)
    label = provenance.kind === 'illustration' ? 'exampleIllustration' : 'exampleVerifiedOutput';
  return (
    <figcaption
      className={cn(
        'text-xs leading-5 text-muted-foreground',
        presentation === 'card'
          ? 'border-t px-4 py-2.5'
          : 'mt-[11px] flex flex-wrap items-center gap-x-3 gap-y-1',
      )}
    >
      {audio && poster && (
        <img src={poster} alt="" className="size-8 shrink-0 rounded-md object-contain" />
      )}
      <p className="min-w-0">{t(label)}</p>
      {provenance && (
        <SourceCredit
          source={source}
          label={provenance.sourceLabel}
          framed={presentation === 'card'}
        />
      )}
    </figcaption>
  );
}

function SourceCredit({
  source,
  label,
  framed,
}: {
  source: string | null;
  label: string;
  framed: boolean;
}) {
  if (!source) return <p>{label}</p>;
  return (
    <a
      href={source}
      className={cn(
        'inline-block underline underline-offset-4 focus-visible:outline-2',
        !framed && 'ms-auto',
      )}
    >
      {label}
    </a>
  );
}
