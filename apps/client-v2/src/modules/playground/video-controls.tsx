'use client';

import { AudioLines } from 'lucide-react';
import { useTranslations } from '../../lib/i18n';
import type { VideoCapabilities } from './contract';
import { VideoFrames } from './video-frames';
import { Choice, Settings } from './fields';
import { useMediaDraftEdit } from './media-draft';
import { useWorkspaceLabels } from './workspace-labels';
import { DurationSelect } from './duration-select';
import type { VideoDraft } from './video-draft';
import type { ReferenceSlot } from './reference-field';

export interface VideoControlsProps {
  creation?: boolean;
  capabilities: VideoCapabilities;
  spec: VideoCapabilities['specifications'][number];
  ratio: string | undefined;
  seconds: number | undefined;
  isAnimating: boolean;
  motion?: ReferenceSlot;
  onMotion: (file?: File) => void;
  first: ReferenceSlot[];
  last: ReferenceSlot[];
  lastFrameReady: boolean;
  requireLast?: boolean;
  framesPending: boolean;
  onCheckLastFrame: () => void;
  onFirst: (slots: ReferenceSlot[]) => void;
  onFirstPending: (pending: boolean) => void;
  onLastPending: (pending: boolean) => void;
  onLast: (slots: ReferenceSlot[]) => void;
  onSwap: () => void;
  draft: VideoDraft;
  update: (values: Partial<VideoDraft>) => void;
}

export function VideoControls({
  capabilities,
  creation = false,
  spec,
  ratio,
  seconds,
  isAnimating,
  first,
  motion,
  onMotion,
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
  draft,
  update,
}: VideoControlsProps) {
  const t = useTranslations('playground');
  const editDraft = useMediaDraftEdit();
  return (
    <>
      {(isAnimating || (!creation && capabilities.references > 0 && lastFrameReady)) && (
        <VideoFrames
          creation={creation}
          {...{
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
          }}
        />
      )}
      {capabilities.motionReference && (
        <label className="grid gap-2 text-xs">
          {t('video')}
          <input
            type="file"
            accept="video/mp4"
            onChange={(event) => {
              editDraft?.();
              const file = event.currentTarget.files?.[0];
              onMotion(file);
              event.currentTarget.value = '';
            }}
          />
          {motion && (
            <span>
              {motion.name}{' '}
              <button
                type="button"
                className="underline"
                onClick={() => {
                  editDraft?.();
                  onMotion();
                }}
              >
                {t('remove', { name: motion.name })}
              </button>
            </span>
          )}
        </label>
      )}
      <VideoSettings
        {...{ creation, capabilities, spec, ratio, seconds, isAnimating, draft, update }}
      />
    </>
  );
}

function VideoSettings({
  creation,
  capabilities,
  spec,
  ratio,
  seconds,
  isAnimating,
  draft,
  update,
}: Pick<
  VideoControlsProps,
  'creation' | 'capabilities' | 'spec' | 'ratio' | 'seconds' | 'isAnimating' | 'draft' | 'update'
>) {
  const t = useTranslations('playground');
  const aspect = !isAnimating && (
    <div className="min-w-0 max-sm:col-span-full">
      <Choice
        label={t('aspectRatio')}
        variant={creation ? 'dropdown' : 'video'}
        value={ratio ?? ''}
        onChange={(value) => update({ aspect: value })}
        options={capabilities.aspectRatios.map((value) => ({
          value,
          label: value === 'auto' ? t('auto') : value,
        }))}
      />
    </div>
  );
  const resolutionSelect = (
    <Choice
      label={t('resolution')}
      variant="video"
      value={spec.resolution}
      onChange={(value) => {
        const next = capabilities.specifications.find(({ resolution }) => resolution === value);
        update({
          resolution: value,
          duration: seconds && next?.durations.includes(seconds) ? seconds : null,
        });
      }}
      options={[
        ...(!spec.resolution ? [{ value: '', label: t('resolution') }] : []),
        ...capabilities.specifications.map(({ resolution }) => ({ value: resolution })),
      ]}
    />
  );
  const duration = !capabilities.motionReference && (
    <DurationSelect
      pills
      value={seconds}
      onChange={(value) => update({ duration: value ?? null })}
      durations={spec.durations}
    />
  );
  const advanced = <VideoAdvanced {...{ creation, capabilities, isAnimating, draft, update }} />;
  return (
    <Settings rowGap={creation ? undefined : 'video'}>
      {duration && <div className="min-w-0 max-sm:col-span-full">{duration}</div>}
      <div className="min-w-0 max-sm:col-span-full">{resolutionSelect}</div>
      {aspect || (!creation && <FrameRatio ratios={capabilities.aspectRatios} />)}
      {advanced}
    </Settings>
  );
}

function VideoAdvanced({
  creation,
  capabilities,
  isAnimating,
  draft,
  update,
}: Pick<VideoControlsProps, 'creation' | 'capabilities' | 'isAnimating' | 'draft' | 'update'>) {
  const t = useTranslations('playground');
  const labels = useWorkspaceLabels();
  return (
    <>
      {capabilities.cameraFixed && !isAnimating ? (
        <Choice
          label={t('camera')}
          displayLabel={creation ? undefined : labels('cameraControl')}
          variant={creation ? 'select' : 'camera'}
          value={cameraValue(draft.fixed)}
          onChange={(value) => update({ fixed: value ? value === 'fixed' : undefined })}
          options={[
            ...(draft.fixed === undefined ? [{ value: '', label: t('camera') }] : []),
            { value: 'auto', label: t('auto') },
            { value: 'fixed', label: t('fixed') },
          ]}
        />
      ) : (
        !creation && (
          <Choice
            variant="camera"
            label={labels('cameraControl')}
            disabled
            value=""
            options={[{ value: '', label: labels('unsupported') }]}
            onChange={() => {}}
          />
        )
      )}
      {!creation && (
        <NativeAudio available={capabilities.generateAudio} audio={draft.audio} update={update} />
      )}
      {creation && capabilities.generateAudio && (
        <label className="col-span-2 flex items-center justify-between gap-2 text-xs font-semibold text-foreground">
          <input
            type="checkbox"
            className="order-last h-5 w-9 cursor-pointer appearance-none rounded-full bg-surface-high p-0.5 before:block before:size-4 before:rounded-full before:bg-white before:shadow-sm checked:bg-brand-teal dark:checked:before:bg-primary-foreground checked:before:translate-x-4 rtl:checked:before:-translate-x-4"
            checked={draft.audio ?? false}
            onChange={(event) => update({ audio: event.target.checked })}
          />
          {t('generateAudio')}
        </label>
      )}
    </>
  );
}

function FrameRatio({ ratios }: { ratios: readonly string[] }) {
  const t = useTranslations('playground');
  const labels = useWorkspaceLabels();
  return (
    <div
      className="grid gap-1.5 text-xs font-semibold text-on-surface-variant max-sm:col-span-full"
      title={labels('unsupported')}
    >
      {t('aspectRatio')}
      <div className="flex gap-1.5">
        {['16:9', '9:16', '1:1']
          .filter((ratio) => ratios.includes(ratio))
          .map((ratio) => (
            <button
              type="button"
              disabled
              key={ratio}
              className="flex-1 cursor-not-allowed rounded-xl bg-surface-low py-1.5 font-medium"
            >
              {ratio}
            </button>
          ))}
        {ratios.every((ratio) => !['16:9', '9:16', '1:1'].includes(ratio)) && (
          <span className="w-full rounded-xl bg-surface-low px-3 py-1.5">
            {labels('unsupported')}
          </span>
        )}
      </div>
    </div>
  );
}
function NativeAudio({
  available,
  audio,
  update,
}: {
  available?: boolean;
  audio?: boolean;
  update: VideoControlsProps['update'];
}) {
  const labels = useWorkspaceLabels();
  const t = useTranslations('playground');
  return (
    <label
      className="col-span-2 flex min-h-10 cursor-pointer items-center gap-2 rounded-2xl bg-surface-low px-4 py-2 text-xs font-semibold has-[:disabled]:cursor-not-allowed focus-within:outline-2"
      title={available ? t('generateAudio') : labels('unsupported')}
    >
      <input
        type="checkbox"
        aria-label={t('generateAudio')}
        className="sr-only"
        disabled={!available}
        checked={audio ?? false}
        onChange={(event) => update({ audio: event.target.checked })}
      />
      <AudioLines className="size-4 text-[#00597c] dark:text-foreground" aria-hidden />
      {labels('syncAudio')}
      <span
        className={
          audio
            ? 'ms-auto rounded-full bg-secondary-container px-2.5 py-0.5 text-[#004b6a] dark:text-on-secondary-container'
            : 'ms-auto rounded-full bg-surface-high px-2.5 py-0.5'
        }
      >
        {available ? labels(audio ? 'on' : 'off') : labels('unsupported')}
      </span>
    </label>
  );
}

function cameraValue(fixed: boolean | undefined) {
  if (fixed === undefined) return '';
  return fixed ? 'fixed' : 'auto';
}
