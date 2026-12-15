'use client';
import type { VideoControlsProps } from './video-controls';
import { useMediaDraftEdit } from './media-draft';
import { useWorkspaceLabels } from './workspace-labels';
import { useTranslations } from '../../lib/i18n';
import { ReferenceField } from './fields';

function SwapFrames({
  creation,
  ready,
  onSwap,
}: Pick<VideoControlsProps, 'creation' | 'onSwap'> & { ready: boolean }) {
  const t = useTranslations('playground');
  const editDraft = useMediaDraftEdit();
  return (
    <button
      type="button"
      disabled={!ready}
      onClick={() => {
        editDraft?.();
        onSwap();
      }}
      className={
        creation
          ? 'col-span-full justify-self-center text-xs text-brand-secondary underline focus-visible:outline-2 disabled:hidden'
          : 'col-span-full justify-self-center text-xs font-medium text-on-surface-variant underline-offset-4 hover:underline focus-visible:outline-2 disabled:absolute disabled:opacity-0'
      }
    >
      {t('swapFrames')}
    </button>
  );
}

export function VideoFrames({
  creation,
  capabilities,
  first,
  last,
  lastFrameReady,
  requireLast,
  framesPending,
  onCheckLastFrame,
  onFirst,
  onFirstPending,
  onLastPending,
  onLast,
  onSwap,
}: Pick<
  VideoControlsProps,
  | 'creation'
  | 'capabilities'
  | 'first'
  | 'last'
  | 'lastFrameReady'
  | 'requireLast'
  | 'framesPending'
  | 'onCheckLastFrame'
  | 'onFirst'
  | 'onFirstPending'
  | 'onLastPending'
  | 'onLast'
  | 'onSwap'
>) {
  const t = useTranslations('playground');
  const labels = useWorkspaceLabels();
  const firstFile = first[0]?.file;
  const end = requireLast ? labels('endFrame') : t('endImage');
  const showLast = lastFrameReady || last.length > 0;
  return (
    <div
      className={`relative grid min-w-0 gap-3 ${showLast ? 'grid-cols-2' : 'grid-cols-1'} ${creation ? '' : 'pb-2.5'}`}
    >
      <ReferenceField
        label={t('startImage')}
        files={first.flatMap(({ file }) => (file ? [file] : []))}
        slots={first}
        onSlotsChange={onFirst}
        onPendingChange={onFirstPending}
        onChange={(files) => onFirst(files.map((file) => ({ name: file.name, file })))}
        maximum={1}
        maxBytes={capabilities.referenceMaxBytes}
        maxDimension={capabilities.referenceMaxDimension}
        help={creation && !firstFile ? t('needsImage') : undefined}
      />
      {showLast && (
        <ReferenceField
          key={lastFrameReady ? 'selectable' : 'unavailable'}
          label={end}
          files={last.flatMap(({ file }) => (file ? [file] : []))}
          slots={last}
          onSlotsChange={onLast}
          onPendingChange={onLastPending}
          onChange={(files) => onLast(files.map((file) => ({ name: file.name, file })))}
          maximum={1}
          canSelect={lastFrameReady}
          maxBytes={capabilities.referenceMaxBytes}
          maxDimension={capabilities.referenceMaxDimension}
        />
      )}
      {lastFrameReady ? (
        <SwapFrames
          creation={creation}
          ready={Boolean(!framesPending && firstFile && last[0]?.file)}
          onSwap={onSwap}
        />
      ) : (
        last.length > 0 && (
          <p role="alert" className="col-span-full text-xs text-destructive">
            {t('lastFrameUnavailable')}{' '}
            <button
              type="button"
              className="underline focus-visible:outline-2"
              onClick={onCheckLastFrame}
            >
              {t('retry')}
            </button>
          </p>
        )
      )}
    </div>
  );
}
