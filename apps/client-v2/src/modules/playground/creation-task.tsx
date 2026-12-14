'use client';

import { useEffect, useRef, useState } from 'react';
import { MediaLoading } from '../../components/ui/media-loading';
import { MediaLightbox } from '../../components/ui/media-lightbox';
import { GeneratedMediaGallery } from './media-gallery';
import { useFormattingLocale, useTranslations } from '../../lib/i18n';
import {
  operations,
  isSettingField,
  settingLabels,
  type AnimationTarget,
  type MediaKind,
  type PlaygroundModel,
} from './contract';
import type { PlaygroundValue } from '../model-content';
import type { MediaOptions, useMediaRequest } from './media-request';
import { StudioOutputs } from './studio-outputs';
import { CopyButton } from '../../components/ui/copy-button';
import { useStudioLabels } from './studio-labels';
import { StudioIdentifier } from './studio-clipboard';
import { creationEvent, emitCreationEvent } from './creation-source';
import { settingName } from './settings-values';

export interface CreationSubmission {
  model: PlaygroundModel;
  prompt: string;
  options: MediaOptions;
}

export function CreationSettings({
  fields,
}: {
  fields?: Record<string, PlaygroundValue | undefined>;
}) {
  const t = useTranslations('playground');
  const format = new Intl.NumberFormat(useFormattingLocale());
  const values = Object.entries(fields ?? {}).filter(([, value]) => value !== undefined);
  return (
    values.length > 0 && (
      <dl className="flex flex-wrap gap-2 text-xs text-on-surface-variant">
        {values.map(([name, value]) => {
          const normalized = settingName(name);
          const label = isSettingField(normalized) ? t(settingLabels[normalized]) : name;
          let display;
          if (typeof value === 'boolean') display = t(value ? 'yes' : 'no');
          else if (typeof value === 'number') display = format.format(value);
          else display = typeof value === 'object' ? JSON.stringify(value) : value;
          return (
            <div
              key={name}
              className="flex max-w-full gap-1 rounded border border-divider px-2 py-1 wrap-anywhere"
            >
              <dt>{label}:</dt>
              <dd>{display}</dd>
            </div>
          );
        })}
      </dl>
    )
  );
}

export function CreationTask({
  animation,
  task,
  request,
  kind,
  error,
  onPrompt,
  onUseImage,
}: {
  animation?: AnimationTarget;
  task?: CreationSubmission;
  request: ReturnType<typeof useMediaRequest>;
  kind: MediaKind;
  error?: string | null;
  onPrompt: (prompt: string) => void;
  onUseImage?: (file: File) => void;
}) {
  const t = useTranslations('playground');
  const creation = useTranslations();
  if (!task && !request.pending && request.items.length === 0) return null;
  return (
    <article id="creation-task" aria-label={t('generations')} className="min-w-0 scroll-mt-28">
      <TaskHeading task={task} request={request} />
      {!task && request.pending && (
        <p role="status" className="mt-2 text-xs text-on-surface-variant">
          {creation('mediaStudio.create.checking')}
        </p>
      )}
      {task && error && (
        <p role="alert" className="mt-3 text-xs text-destructive">
          {error}
        </p>
      )}
      {task && request.pending && (
        <MediaLoading label={t('generating')} className="mt-4 aspect-video w-full rounded-2xl" />
      )}
      {request.items.length > 0 && (
        <GeneratedMediaGallery kind={kind} items={request.items}>
          <StudioOutputs
            animation={animation}
            items={request.items}
            onDownload={
              task?.options.creationSource
                ? () => {
                    if (task.options.creationSource)
                      emitCreationEvent(
                        creationEvent('result_downloaded', task.options.creationSource),
                      );
                  }
                : undefined
            }
            kind={kind}
            onPrompt={onPrompt}
            onUseImage={onUseImage}
          />
        </GeneratedMediaGallery>
      )}
      {task && (
        <>
          <p className="mt-2 text-xs text-on-surface-variant">{creation('creation.billingHelp')}</p>
          <TaskInputs task={task} />
        </>
      )}
    </article>
  );
}

function SubmittedReference({ file }: { file: File }) {
  const t = useTranslations('playground');
  const locale = useFormattingLocale();
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState('');
  const media = useRef<HTMLImageElement | HTMLVideoElement | null>(null);
  const kind = file.type.startsWith('video/') ? 'video' : 'image';
  useEffect(() => {
    const url = URL.createObjectURL(file);
    if (media.current) media.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return (
    <figure className="w-24 min-w-0">
      <button
        type="button"
        aria-label={`${t('enlarge')}: ${file.name}`}
        onClick={() => {
          setPreview(media.current?.src ?? '');
          setOpen(true);
        }}
        className="w-full rounded-lg focus-visible:outline-2"
      >
        {kind === 'video' ? (
          <video
            ref={(element) => {
              media.current = element;
            }}
            aria-label={file.name}
            muted
            preload="metadata"
            className="aspect-square w-full rounded-lg bg-black object-contain"
          />
        ) : (
          <img
            ref={(element) => {
              media.current = element;
            }}
            alt={file.name}
            className="aspect-square w-full rounded-lg bg-black object-contain"
          />
        )}
      </button>
      <MediaLightbox
        items={[{ id: preview, kind, src: preview, alt: file.name }]}
        index={0}
        open={open}
        onOpenChange={setOpen}
        locale={locale}
        labels={{
          title: t('enlarge'),
          close: t('close'),
          loading: t('checking'),
          error: t('playbackFailed'),
        }}
      />
      <figcaption className="mt-1 truncate text-xs text-on-surface-variant" title={file.name}>
        {file.name}
      </figcaption>
    </figure>
  );
}

function TaskInputs({ task }: { task: CreationSubmission }) {
  const t = useTranslations('playground');
  const promptClass = 'whitespace-pre-wrap text-sm leading-6 text-foreground wrap-anywhere';
  return (
    <div className="mt-4 grid gap-3">
      {task.prompt.length > 240 ? (
        <details className="min-w-0">
          <summary className="cursor-pointer text-sm leading-6 text-foreground wrap-anywhere focus-visible:outline-2">
            {t('prompt')}: {task.prompt.slice(0, 240)}…
          </summary>
          <p className={promptClass}>{task.prompt}</p>
        </details>
      ) : (
        <p className={promptClass}>{task.prompt}</p>
      )}
      <CreationSettings fields={task.options.fields} />
      {(task.options.files?.length ?? 0) > 0 && (
        <div className="flex flex-wrap gap-2">
          {task.options.files?.map((file, index) => (
            <SubmittedReference key={`${index}:${file.name}`} file={file} />
          ))}
        </div>
      )}
    </div>
  );
}

function TaskHeading({
  task,
  request,
}: {
  task?: CreationSubmission;
  request: ReturnType<typeof useMediaRequest>;
}) {
  const t = useTranslations('playground');
  const media = useTranslations('mediaStudio');
  const labels = useStudioLabels();
  const operation = task?.options.operation;
  const label = operationLabel(operation);
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 className="text-sm font-semibold">
        {task?.model.name ?? t('generations')}
        {task && (
          <span className="ms-2 text-xs font-normal text-on-surface-variant">{t(label)}</span>
        )}
      </h3>
      <StudioIdentifier value={request.identifier} />
      {task?.prompt && (
        <CopyButton
          label={labels('copy')}
          value={task.prompt}
          copiedLabel={t('copied')}
          failedLabel={t('copyFailed')}
          className="rounded-full bg-surface-low px-3 py-1.5 text-xs font-medium hover:bg-surface-container"
        />
      )}
      {request.pending && (
        <div className="text-xs text-on-surface-variant">
          <button
            type="button"
            onClick={request.stop}
            className="ms-3 min-h-8 rounded px-2 underline focus-visible:outline-2"
          >
            {t('stopObserving')}
          </button>
        </div>
      )}
      {!request.pending && request.items.length > 0 && !request.error && (
        <p
          role="status"
          className="order-first inline-flex items-center gap-1.5 rounded-full bg-success-surface px-3 py-1 text-xs font-bold text-success"
        >
          <span className="size-1.5 rounded-full bg-current" />
          {media('state.success')}
        </p>
      )}
    </div>
  );
}

function operationLabel(operation: MediaOptions['operation'] | undefined) {
  if (operation === operations.edit) return 'imageEdit';
  if (operation === operations.image) return 'imageGenerate';
  if (operation === operations.animate) return 'imageToVideo';
  return 'textToVideo';
}
