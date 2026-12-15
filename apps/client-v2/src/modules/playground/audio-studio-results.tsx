'use client';

import { StudioCodeExample, StudioIdentifier } from './studio-clipboard';
import { Download } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { MediaLoading } from '../../components/ui/media-loading';
import { useTranslations } from '../../lib/i18n';
import { AudioStudioPlayer } from './audio-studio-player';
import { CopyText } from './copy-text';
import { EmptyMediaCanvas } from './empty-media-canvas';
import { useWorkspaceLabels } from './workspace-labels';
import type { PlaygroundMediaProps } from './contract';
import type { Generation } from './media-request';
import type { useMediaWorkspace } from './use-media-workspace';

interface ResultsProps extends PlaygroundMediaProps {
  state: ReturnType<typeof useMediaWorkspace>;
}

export function AudioStudioResults({ model, examples, state }: ResultsProps) {
  const labels = useWorkspaceLabels();
  const t = useTranslations('playground');
  const query = useSearchParams();
  const selected = query?.get('showcase');
  const { request } = state;
  const example = selected
    ? examples.find((item) => item.showcase?.id === selected)
    : examples.find((item) => item.url);
  const [key, setKey] = useState<string>();
  const current = request.items.find((item) => item.id === key) ?? request.items[0];
  return (
    <section
      aria-label={labels('results')}
      className="min-w-0 rounded-[24px] bg-card p-4 shadow-[0_8px_30px_rgba(15,23,42,0.05)] sm:p-6"
    >
      {request.pending && <MediaLoading className="h-64 w-full" label={t('generating')} />}
      {!request.pending && !current && !example?.url && (
        <div className="flex min-h-64 flex-col rounded-[20px] bg-[#0B0E14] dark:bg-surface-dim p-5 text-white">
          <EmptyMediaCanvas kind="audio" light={false} />
        </div>
      )}
      {!request.pending && (current || example?.url) && (
        <AudioTake
          model={model}
          identifier={request.identifier}
          output={current}
          sample={example}
          confirmed={!request.error}
          onPrompt={state.fileOnly ? undefined : state.applyPrompt}
        />
      )}
      {request.items.length > 1 && (
        <div role="group" aria-label={t('generations')} className="mt-4 flex flex-wrap gap-2">
          {request.items.map((item, index) => (
            <button
              type="button"
              key={item.id}
              aria-pressed={item === current}
              className="size-8 rounded-full bg-surface-low text-xs focus-visible:outline-2 aria-pressed:bg-primary aria-pressed:text-primary-foreground"
              onClick={() => setKey(item.id)}
            >
              {index + 1}
            </button>
          ))}
        </div>
      )}
      <StudioCodeExample code={model.curlExample} />
    </section>
  );
}

type Sample = PlaygroundMediaProps['examples'][number];
function audioTrack(model: PlaygroundMediaProps['model'], output?: Generation, sample?: Sample) {
  if (output)
    return {
      url: output.url,
      title: model.name,
      format: fileFormat(output.type),
      script: output.prompt,
      text: output.text,
      example: false,
    };
  if (sample?.url)
    return {
      url: sample.url,
      title: sample.title ?? model.name,
      format: undefined,
      script: sample.prompt,
      text: undefined,
      example: true,
    };
  return null;
}
interface TakeProps {
  model: PlaygroundMediaProps['model'];
  identifier?: string;
  confirmed: boolean;
  onPrompt?: (value: string) => void;
}
function TakeHeading({
  track,
  model,
  confirmed,
  identifier,
  onPrompt,
}: TakeProps & { track: NonNullable<ReturnType<typeof audioTrack>> }) {
  const t = useTranslations('playground');
  const { example, script, text, url, format } = track;
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 text-xs">
      <div className="flex min-w-0 flex-wrap items-center gap-2.5 text-[12.5px]">
        {!example && confirmed && (
          <span
            role="status"
            className="inline-flex items-center gap-1.5 rounded-full bg-savings-surface px-2.5 py-1 font-semibold text-savings-foreground"
          >
            <span className="size-1.5 rounded-full bg-current" />
            {t('historySucceeded')}
          </span>
        )}
        {example && (
          <span className="rounded-full bg-surface-low px-2.5 py-1 font-semibold text-on-surface-variant">
            {t('examples')}
          </span>
        )}
        <StudioIdentifier value={identifier} />
        <span className="truncate font-mono-tabular text-muted-foreground" title={model.id}>
          {model.id}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {onPrompt && script && text === undefined && (
          <button
            type="button"
            className="rounded-full bg-surface-low px-3 py-1.5 font-medium hover:bg-surface-container focus-visible:outline-2"
            onClick={() => onPrompt(script)}
          >
            {t('usePrompt')}
          </button>
        )}
        {format && (
          <a
            href={url}
            download={`oneaster-audio.${format}`}
            aria-label={t('download')}
            className="inline-flex items-center gap-1.5 rounded-full bg-primary px-3.5 py-1.5 font-semibold text-primary-foreground hover:bg-primary-hover focus-visible:outline-2"
          >
            <Download aria-hidden className="size-4" />
            {t('download')} {format.toUpperCase()}
          </a>
        )}
      </div>
    </div>
  );
}
function AudioTake({
  model,
  output,
  sample,
  confirmed,
  identifier,
  onPrompt,
}: TakeProps & { output?: Generation; sample?: Sample }) {
  const t = useTranslations('playground');
  const labels = useWorkspaceLabels();
  const track = audioTrack(model, output, sample);
  if (!track) return null;
  const { title, url, text, format } = track;
  const content = text ?? track.script;
  return (
    <div className="grid min-w-0 gap-4">
      <TakeHeading
        identifier={output ? identifier : undefined}
        model={model}
        track={track}
        confirmed={confirmed}
        onPrompt={onPrompt}
      />
      {text === undefined && <AudioStudioPlayer key={url} url={url} title={title} />}
      {content && (
        <div className="min-w-0 rounded-2xl bg-surface-subtle p-4">
          <div className="mb-1 flex items-center justify-between gap-2">
            <span className="font-mono-tabular text-[10.5px] font-semibold tracking-wider text-muted-foreground uppercase">
              {text !== undefined ? t('transcription') : labels('script')}
            </span>
            <CopyText key={url} text={content} />
          </div>
          <p className="max-h-60 overflow-auto text-[15px] leading-relaxed whitespace-pre-wrap wrap-anywhere">
            {content}
          </p>
        </div>
      )}
      {format && (
        <div className="flex flex-wrap items-center gap-2 border-t border-divider pt-4 font-mono-tabular text-xs text-on-surface-variant">
          <span>
            {t('model')} · <bdi className="wrap-anywhere">{model.id}</bdi>
          </span>
          <span>
            {labels('format')} · {format.toUpperCase()}
          </span>
        </div>
      )}
    </div>
  );
}

function fileFormat(type: string) {
  if (type === 'audio/mpeg') return 'mp3';
  if (type === 'text/plain') return 'txt';
  return type.split('/')[1];
}
