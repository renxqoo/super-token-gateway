'use client';

import { ImageResults } from './image-results';
import { ImageDownload } from './image-export';
import { WorkspaceResults, type WorkspaceInput } from './workspace-views';
import { EmptyMediaCanvas } from './empty-media-canvas';
import { Download } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { AudioResult } from './audio-result';
import { VideoResult } from './video-result';
import { useWorkspaceLabels } from './workspace-labels';
import { MediaLoading } from '../../components/ui/media-loading';
import { cn } from '../../lib/cn';
import { useFormattingLocale, useTranslations } from '../../lib/i18n';
import type { MediaKind, PlaygroundExample } from './contract';
import { CopyText } from './copy-text';
import { iconButton } from './fields';
import type { Generation } from './media-request';
import type { HistoryScope } from './history-contract';
import { MediaHistory } from './media-history';
import type { RestoredGeneration } from './audio-history-detail';
import { prepareReferenceImage } from './reference-images';
import { mediaDraftSignal, useMediaDraftEdit } from './media-draft';
import { MediaAsset } from './media-asset';
import { GeneratedMediaGallery } from './media-gallery';

export function MediaResults({
  input,
  kind,
  tone = 'dark',
  items,
  examples,
  pending,
  restoring = false,
  tab,
  onTab,
  onPrompt,
  scope,
  onReuse,
  onUseImage,
}: {
  kind: MediaKind;
  input: () => WorkspaceInput;
  tone?: 'dark' | 'light';
  items: readonly Generation[];
  examples?: readonly PlaygroundExample[];
  pending: boolean;
  restoring?: boolean;
  tab: string;
  onTab: (tab: string) => void;
  onPrompt: (prompt: string) => void;
  scope: HistoryScope | null;
  onReuse?: (generation: RestoredGeneration) => void;
  onUseImage?: (file: File) => void;
}) {
  const t = useTranslations('playground');
  const light = tone === 'light';
  const [selected, setSelected] = useState<string>();
  return (
    <WorkspaceResults
      video={kind === 'video'}
      tab={tab}
      busy={pending || restoring}
      onTab={onTab}
      light={light}
      input={input}
      output={() => items.map(({ type, size, text }) => ({ type, size, text }))}
      history={<MediaHistory scope={scope} onReuse={onReuse} />}
    >
      {pending && (
        <div className="p-2">
          <MediaLoading label={t('generating')} className={loadingClass(kind)} />
        </div>
      )}
      {kind === 'image' && (items.length > 0 || !pending) && (
        <GeneratedMediaGallery kind={kind} items={items}>
          <ImageResults
            items={items}
            examples={examples}
            selected={selected}
            onSelect={setSelected}
            renderActions={(item) => (
              <AssetActions
                key={item.id}
                item={item}
                kind={kind}
                onPrompt={onPrompt}
                onUseImage={onUseImage}
              />
            )}
          />
        </GeneratedMediaGallery>
      )}
      {kind !== 'image' && items.length > 0 && (
        <GeneratedMediaGallery kind={kind} items={items}>
          <div className="flex flex-1 flex-col gap-4">
            {items.map((item) => (
              <DetailItem key={item.id} item={item} kind={kind} onPrompt={onPrompt} />
            ))}
          </div>
        </GeneratedMediaGallery>
      )}
      {kind !== 'image' && items.length === 0 && !pending && (
        <MediaStart kind={kind} examples={examples} light={light} />
      )}
    </WorkspaceResults>
  );
}

function DetailItem({ kind, item, onPrompt }: Parameters<typeof GeneratedCard>[0]) {
  if (item.text !== undefined) return <GeneratedCard item={item} kind={kind} onPrompt={onPrompt} />;
  const props = { url: item.url, title: item.prompt, item, onPrompt };
  return kind === 'video' ? (
    <VideoResult {...props} />
  ) : (
    <AudioResult {...props} script={item.prompt} />
  );
}
function audioCaption(example: PlaygroundExample) {
  const parts = [example.prompt, example.description, example.title, example.alt];
  return parts.find((text) => text?.trim()) ?? '';
}

function MediaStart({
  kind,
  examples,
  light,
}: {
  kind: 'audio' | 'video';
  examples?: readonly PlaygroundExample[];
  light: boolean;
}) {
  const t = useTranslations('playground');
  const example = examples?.find((item) => item.url);
  if (kind === 'video')
    return (
      <VideoResult
        key={example?.url}
        url={example?.url}
        poster={example?.poster}
        title={example?.alt ?? example?.title ?? t('videoHint')}
      />
    );
  if (!example?.url) return <EmptyMediaCanvas kind={kind} light={light} />;
  return (
    <AudioResult
      key={example.url}
      url={example.url}
      title={example.alt ?? example.title}
      script={audioCaption(example)}
    />
  );
}

export function GeneratedCard({
  kind,
  item,
  onPrompt,
  onUseImage,
  children,
  compact = false,
  onDownload,
}: {
  children?: React.ReactNode;
  compact?: boolean;
  onDownload?: () => void;
  kind: MediaKind;
  item: Generation;
  onPrompt: (prompt: string) => void;
  onUseImage?: (file: File) => void;
}) {
  return (
    <article
      className={cn(
        'min-w-0 rounded-2xl',
        compact ? 'overflow-hidden bg-white/5' : 'flex flex-col gap-5',
        !compact && kind === 'image' && 'flex-1 justify-evenly',
        kind === 'audio' && (compact ? 'border border-white/12' : 'bg-white/[0.06] p-4'),
      )}
    >
      {item.text === undefined ? (
        <MediaAsset
          key={item.id}
          kind={kind}
          preview={kind !== 'audio'}
          previewId={item.id}
          url={item.url}
          alt={item.prompt}
          className={compact ? 'h-28 max-h-32' : 'aspect-video rounded-2xl'}
        />
      ) : (
        <div className="p-3">
          <pre className="max-h-72 overflow-auto whitespace-pre-wrap wrap-anywhere">
            {item.text}
          </pre>
          <CopyText text={item.text} />
        </div>
      )}
      {children}
      <AssetActions
        key={`actions-${item.id}`}
        {...{ item, kind, compact, onDownload, onUseImage, onPrompt }}
      />
    </article>
  );
}

export function AssetActions({
  item,
  kind,
  onPrompt,
  onUseImage,
  compact = false,
  onDownload,
}: Parameters<typeof GeneratedCard>[0]) {
  const t = useTranslations('playground');
  const labels = useWorkspaceLabels();
  const editDraft = useMediaDraftEdit();
  const [reuseError, setReuseError] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  async function reuseImage() {
    const draftSignal = editDraft?.();
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    const signal = mediaDraftSignal(controller.signal, draftSignal);
    try {
      const response = await fetch(item.url, { signal });
      if (!response.ok) throw new Error('unavailable');
      const blob = await response.blob();
      signal.throwIfAborted();
      const file = await prepareReferenceImage(
        new File([blob], 'generation.png', { type: blob.type }),
        signal,
      );
      signal.throwIfAborted();
      onUseImage?.(file);
      setReuseError(false);
    } catch {
      if (!signal.aborted) setReuseError(true);
    }
  }
  if (kind === 'image' && !compact)
    return (
      <>
        <FileDetails extension={mediaExtension(item.type)} size={item.size} />
        <ReusePrompt item={item} audio={false} onPrompt={onPrompt} />
        <ImageDownload url={item.url} type={item.type} onDownload={onDownload} />
        <button
          type="button"
          className="rounded-full bg-primary px-3.5 py-1.5 text-xs font-semibold text-primary-foreground disabled:cursor-not-allowed disabled:opacity-50"
          aria-label={t('useImageReference')}
          disabled={!onUseImage}
          onClick={() => void reuseImage()}
        >
          {labels('reuse')}
        </button>
        {reuseError && <p role="alert">{t('historyAssetUnavailable')}</p>}
      </>
    );
  return (
    <StandardActions
      {...{ item, kind, compact, onDownload, onPrompt, onUseImage, reuseImage, reuseError }}
    />
  );
}
function StandardActions({
  item,
  kind,
  compact,
  onDownload,
  onPrompt,
  onUseImage,
  reuseImage,
  reuseError,
}: Parameters<typeof GeneratedCard>[0] & { reuseImage: () => Promise<void>; reuseError: boolean }) {
  const t = useTranslations('playground');
  const actionClass = compact
    ? 'text-xs underline text-brand-secondary'
    : 'rounded-full bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground hover:opacity-90';
  const extension = mediaExtension(item.type);
  const audio = !compact && kind === 'audio';

  return (
    <div
      className={
        compact
          ? 'contents'
          : cn(
              'flex min-w-0 flex-wrap items-center gap-2 rounded-2xl px-4 py-3',
              kind === 'image' && 'bg-surface-low',
              audio && 'justify-between p-0',
            )
      }
    >
      <div className={compact ? 'flex min-w-0 items-center gap-2 p-2.5' : 'contents'}>
        {!compact && <FileDetails extension={extension} size={item.size} />}
        <ReusePrompt item={item} audio={audio} onPrompt={onPrompt} />
        <a
          className={
            compact
              ? iconButton
              : 'inline-flex items-center gap-1.5 rounded-full bg-white px-4 py-2 text-xs font-semibold text-obsidian hover:opacity-85'
          }
          aria-label={t('download')}
          href={item.url}
          download={`oneaster-${kind}.${extension}`}
          onClick={onDownload}
        >
          {compact ? <Download className="size-4" /> : t('download')}
        </a>
      </div>
      {kind === 'image' && onUseImage && (
        <div className={compact ? 'flex flex-wrap gap-3 px-3 pb-3' : 'flex flex-wrap gap-3'}>
          <button type="button" className={actionClass} onClick={() => void reuseImage()}>
            {t('useImageReference')}
          </button>
          {reuseError && <p role="alert">{t('historyAssetUnavailable')}</p>}
        </div>
      )}
    </div>
  );
}

function fileUnit(size: number) {
  if (size >= 1_000_000) return ['megabyte', 1_000_000] as const;
  if (size >= 1000) return ['kilobyte', 1000] as const;
  return ['byte', 1] as const;
}

function FileDetails({ extension, size }: { extension: string; size: number }) {
  const locale = useFormattingLocale();
  const [unit, divisor] = fileUnit(size);
  return (
    <span dir="ltr" className="font-mono-tabular text-xs uppercase opacity-80">
      {extension}
      <bdi className="ms-2 normal-case opacity-80">
        {new Intl.NumberFormat(locale, { style: 'unit', unit, maximumFractionDigits: 2 }).format(
          size / divisor,
        )}
      </bdi>
    </span>
  );
}

function ReusePrompt({
  item,
  audio,
  onPrompt,
}: {
  item: Generation;
  audio: boolean;
  onPrompt: (prompt: string) => void;
}) {
  const t = useTranslations('playground');
  if (!item.prompt) return null;
  return (
    <button
      type="button"
      className={cn(
        'min-w-0 flex-1 text-start text-xs text-current opacity-85 hover:underline focus-visible:outline-2',
        audio && item.text === undefined
          ? 'order-first mb-4 max-h-44 basis-full overflow-y-auto rounded-xl bg-white/[0.055] p-4 text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere'
          : 'truncate',
      )}
      title={item.prompt}
      aria-label={`${t('usePrompt')}: ${item.prompt}`}
      onClick={() => onPrompt(item.prompt)}
    >
      {item.prompt}
    </button>
  );
}

function mediaExtension(type: string) {
  return (
    ({ 'audio/mpeg': 'mp3', 'image/jpeg': 'jpg', 'text/plain': 'txt' } as Record<string, string>)[
      type
    ] ?? type.split('/')[1]
  );
}

function loadingClass(kind: MediaKind) {
  if (kind === 'video') return 'aspect-video max-w-sm';
  if (kind === 'audio') return 'h-16 max-w-sm aspect-auto';
  return 'max-w-sm';
}
