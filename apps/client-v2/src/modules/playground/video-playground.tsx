'use client';

import { CreationStyle } from './creation-style';
import { CreationOperation } from './creation-operation';
import { useContext, useMemo, useState } from 'react';
import { PlaygroundScope, type PlaygroundAccess } from './access';
import {
  operations,
  type PlaygroundPresentation,
  type PlaygroundMediaProps,
  type VideoCapabilities,
} from './contract';
import { estimateMediaCost } from './price';
import { VideoControls } from './video-controls';
import { useVideoConfiguration } from './use-video-configuration';
import { useRouter } from '../../lib/navigation';
import { MediaWorkspace } from './media-workspace';
import { settingValues } from './settings-values';
import {
  videoSelection,
  videoReferenceValue,
  validFrames,
  canGenerateVideo,
  videoPreset,
} from './video-draft';

type Props = PlaygroundMediaProps &
  PlaygroundPresentation & {
    capabilities?: VideoCapabilities;
  };
export function VideoPlayground(props: Props) {
  const creation = useContext(CreationStyle) || props.presentation === 'creation';
  const preview =
    !creation && props.model.referenceVisual?.kind === 'video'
      ? props.model.referenceVisual
      : undefined;
  return (
    <CreationStyle value={creation}>
      <PlaygroundScope modelId={props.model.id}>
        {(access) => (
          <VideoGenerator {...props} capabilities={props.capabilities ?? preview} access={access} />
        )}
      </PlaygroundScope>
    </CreationStyle>
  );
}

const noFrames: ReturnType<typeof useVideoConfiguration>['first'] = [];
function VideoGenerator({
  capabilities: initialCapabilities,
  rates: initialRates,
  access,
  ...props
}: Props & { access: PlaygroundAccess }) {
  const creation = useContext(CreationStyle);
  const configuration = useVideoConfiguration(props.model, access.identity, {
    capabilities: initialCapabilities,
    rates: initialRates,
  });
  const {
    capabilities,
    rates,
    first,
    setFirst,
    motion,
    setMotion,
    last,
    setLast,
    animate,
    setAnimate,
    requireLast,
    draft,
    update,
  } = configuration;
  function stage(set: typeof setFirst) {
    return (files: typeof first) => {
      if (!isAnimating && files.length > 0) setAnimate(true);
      set(files);
    };
  }
  const router = useRouter();
  const [firstPending, setFirstPending] = useState(false);
  const [lastPending, setLastPending] = useState(false);
  const files = useMemo(
    () => [...first, ...last].flatMap(({ file }) => (file ? [file] : [])),
    [first, last],
  );
  const { isAnimating, spec, seconds, ratio, audio, supported } = videoSelection(
    capabilities,
    draft,
    animate,
  );
  return (
    <MediaWorkspace
      {...props}
      access={access}
      kind="video"
      priceMicro={videoEstimate({ rates, spec, seconds, audio })}
      capabilities={capabilities}
      {...configuration.workspace}
      {...videoPromptBounds(capabilities, isAnimating)}
      configurationUnavailable={Boolean(capabilities && !supported)}
      canGenerate={
        motionReady(capabilities, motion?.file) &&
        canGenerateVideo({ spec, seconds, isAnimating, files, ratio }) &&
        validFrames({
          first,
          last,
          isAnimating,
          requireLast,
          lastFrameReady: capabilities?.supportsLastFrame === true,
          pending: firstPending || lastPending,
        })
      }
      onReferenceChange={(name, value) => update(videoReferenceValue(name, value))}
      onExample={({ settings }) => {
        if (!capabilities) return false;
        const preset = videoPreset(capabilities, { draft, isAnimating }, settingValues(settings));
        update(preset.values);
        return preset.skipped;
      }}
      options={
        videoOptions(configuration, { isAnimating, spec, seconds, ratio, audio }, files) ??
        undefined
      }
      mode={
        <CreationOperation
          creation={creation}
          capabilities={capabilities}
          selected={isAnimating}
          requireLast={requireLast}
          onChange={setAnimate}
        />
      }
      controls={
        capabilities && (
          <VideoControls
            creation={creation}
            capabilities={capabilities}
            spec={spec ?? { resolution: '', durations: [] }}
            ratio={ratio}
            seconds={seconds}
            isAnimating={isAnimating}
            motion={motion}
            onMotion={(file) => setMotion(file ? { name: file.name, file } : undefined)}
            first={isAnimating ? first : noFrames}
            last={isAnimating ? last : noFrames}
            lastFrameReady={capabilities?.supportsLastFrame === true}
            requireLast={requireLast}
            framesPending={firstPending || lastPending}
            onCheckLastFrame={() => router.refresh()}
            onFirst={stage(setFirst)}
            onFirstPending={setFirstPending}
            onLastPending={setLastPending}
            onLast={stage(setLast)}
            onSwap={() => {
              setFirst(last);
              setLast(first);
            }}
            draft={draft}
            update={update}
          />
        )
      }
    />
  );
}

function videoEstimate({
  rates,
  spec,
  seconds,
  audio,
}: {
  rates: Props['rates'];
  spec?: VideoCapabilities['specifications'][number];
  seconds?: number;
  audio?: boolean;
}) {
  return rates && spec && seconds !== undefined
    ? estimateMediaCost(rates, { resolution: spec.resolution, duration: seconds, audio })
    : undefined;
}
function videoOptions(
  configuration: ReturnType<typeof useVideoConfiguration>,
  selection: Pick<
    ReturnType<typeof videoSelection>,
    'isAnimating' | 'spec' | 'seconds' | 'ratio' | 'audio'
  >,
  files: File[],
) {
  const { capabilities, motion, first, last, draft } = configuration;
  const { isAnimating, spec, seconds, ratio, audio } = selection;
  if (!spec) return null;
  return () => ({
    operation: isAnimating ? operations.animate : operations.video,
    files: isAnimating
      ? [...files, ...(capabilities?.motionReference && motion?.file ? [motion.file] : [])]
      : [],
    referenceRoles: isAnimating
      ? [
          ...first.map(() => 'first_frame' as const),
          ...last.map(() => 'last_frame' as const),
          ...(capabilities?.motionReference && motion?.file ? ['motion_reference' as const] : []),
        ]
      : [],
    fields: {
      resolution: spec.resolution,
      durationSeconds: seconds,
      aspectRatio: isAnimating ? undefined : ratio,
      cameraFixed: isAnimating ? undefined : draft.fixed,
      generateAudio: audio,
    },
  });
}

function motionReady(capabilities: VideoCapabilities | undefined, file: File | undefined) {
  if (!capabilities?.motionReference) return true;
  return (
    file?.type === 'video/mp4' &&
    file.size > 0 &&
    file.size <= capabilities.motionReference.maxBytes
  );
}

function videoPromptBounds(capabilities: VideoCapabilities | undefined, isAnimating: boolean) {
  return {
    maxLength: capabilities?.maxPrompt,
    minLength: capabilities?.minPrompt ?? 0,
    promptRequired: !isAnimating || (capabilities?.minPrompt ?? 0) > 0,
  };
}
