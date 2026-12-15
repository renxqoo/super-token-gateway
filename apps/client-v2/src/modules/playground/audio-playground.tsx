'use client';

import { useState, type ComponentProps } from 'react';
import { useTranslations } from '../../lib/i18n';
import { PlaygroundScope, type PlaygroundAccess } from './access';
import {
  type AudioCapabilities,
  type PlaygroundMediaProps,
  type PlaygroundPresentation,
} from './contract';
import { settingValues } from './settings-values';
import { PlaybackProvider } from './speech-panel';
import { useWorkspaceLabels } from './workspace-labels';
import { Choice } from './fields';
import { MediaWorkspace } from './media-workspace';
import { AudioStudioSpeech } from './audio-studio-speech';
import { AudioControls } from './audio-controls';
import {
  initialAudioDraft,
  audioPreset,
  validAudioDraft,
  audioOptions,
  isAudioOperation,
  type AudioDraft,
} from './audio-draft';

interface Props
  extends PlaygroundMediaProps, Pick<PlaygroundPresentation, 'renderHeader' | 'renderNavigation'> {
  voices: readonly { label: string; value: string }[];
  capabilities?: AudioCapabilities;
}
const operationNames = {
  speech: 'tts',
  music: 'music',
  transcribe: 'transcription',
  translate: 'translation',
} as const;
export function AudioPlayground(props: Props) {
  return (
    <PlaybackProvider>
      <PlaygroundScope modelId={props.model.id}>
        {(access) => (
          <AudioGenerator
            {...props}
            capabilities={
              props.model.referenceDraft?.kind === 'audio'
                ? props.model.referenceDraft
                : props.capabilities
            }
            access={access}
          />
        )}
      </PlaygroundScope>
    </PlaybackProvider>
  );
}
function AudioGenerator({
  access,
  voices,
  capabilities,
  ...props
}: Props & { access: PlaygroundAccess }) {
  const [draft, setDraft] = useState(() =>
    initialAudioDraft(props.model, { capabilities, voices }),
  );
  const [selected, setSelected] = useState<AudioCapabilities['operations'][number]>();
  const [file, setFile] = useState<File>();
  const [missingFile, setMissingFile] = useState<string>();
  const [invalidFile, setInvalidFile] = useState(false);
  const operation =
    selected && capabilities?.operations.includes(selected)
      ? selected
      : capabilities?.operations[0];
  const ready = Boolean(operation);
  const valid = !missingFile && validAudioDraft(operation, draft, file);
  function update(values: Partial<AudioDraft>) {
    setDraft((previous) => ({ ...previous, ...values }));
  }
  return (
    <MediaWorkspace
      {...props}
      access={access}
      kind="audio"
      canGenerate={!ready || valid}
      audioOperation={operation}
      promptRequired={!operation || operation === 'speech'}
      maxLength={audioPromptLimit(operation, capabilities)}
      mode={
        <AudioMode
          studio={Boolean(props.renderHeader)}
          capabilities={capabilities}
          operation={operation}
          onChange={setSelected}
        />
      }
      onReset={() => {
        setDraft(initialAudioDraft(props.model, { capabilities, voices }));
        setSelected(undefined);
        setFile(undefined);
        setMissingFile(undefined);
        setInvalidFile(false);
      }}
      onHistoryReuse={({ detail, references }, example) => {
        const next = detail.operation.slice('audio.'.length);
        if (isAudioOperation(next)) setSelected(next);
        const input = references.find(({ reference }) => reference.role === 'audio_input');
        setFile(input?.file);
        setMissingFile(input && !input.file ? input.reference.name : undefined);
        const preset = audioPreset(settingValues(example.settings), { capabilities, voices });
        update(preset.values);
        return preset.skipped;
      }}
      onReferenceChange={(name, value) => {
        if (typeof value === 'string') update({ [name]: value });
      }}
      onExample={({ settings }) => {
        const { values, skipped } = audioPreset(settingValues(settings), { capabilities, voices });
        update(values);
        return skipped;
      }}
      options={
        ready && operation
          ? () =>
              audioOptions(operation, {
                draft,
                file,
                protocol: capabilities?.speechProtocol,
                taskPath: capabilities?.taskPath,
              })
          : undefined
      }
      controls={
        <ConfiguredAudioControls
          studio={Boolean(props.renderHeader)}
          capabilities={capabilities}
          operation={operation}
          local={props.model.referenceDraft?.kind === 'audio'}
          voices={voices}
          draft={draft}
          update={update}
          file={file}
          missingFile={missingFile}
          onFile={(next) => {
            setFile(next);
            setMissingFile(undefined);
          }}
          invalid={invalidFile}
          onInvalid={setInvalidFile}
        />
      }
    />
  );
}

function audioPromptLimit(
  operation: AudioCapabilities['operations'][number] | undefined,
  capabilities?: AudioCapabilities,
) {
  return operation ? capabilities?.maxPrompt : undefined;
}
function AudioMode({
  studio,
  capabilities,
  operation,
  onChange,
}: {
  capabilities?: AudioCapabilities;
  operation?: AudioCapabilities['operations'][number];
  studio: boolean;
  onChange: (operation: AudioCapabilities['operations'][number]) => void;
}) {
  const t = useTranslations('playground');
  const labels = useWorkspaceLabels();
  if (!capabilities || !operation) return null;
  const speech = operation === 'speech' && !studio;

  return (
    <div
      className={
        studio
          ? '[&_.bg-primary]:bg-card [&_.bg-primary]:text-foreground [&_.bg-primary]:shadow-sm'
          : 'flex flex-wrap gap-2'
      }
    >
      <Choice
        label={t('audioOperation')}
        variant={studio ? 'modes' : 'audio'}
        value={operation}
        onChange={(value) => {
          if (isAudioOperation(value)) onChange(value);
        }}
        options={capabilities.operations.map((value) => ({
          value,
          label: t(operationNames[value]),
        }))}
      />
      {speech && (
        <button
          type="button"
          disabled
          title={labels('unsupported')}
          className="rounded-full bg-surface-low px-3.5 py-1.5 text-xs font-medium text-on-surface-variant disabled:cursor-not-allowed"
        >
          {labels('clone')}
        </button>
      )}
      {speech && !capabilities.operations.includes('transcribe') && (
        <button
          type="button"
          disabled
          title={labels('unsupported')}
          className="rounded-full bg-surface-low px-3.5 py-1.5 text-xs font-medium text-on-surface-variant disabled:cursor-not-allowed"
        >
          {labels('transcribe')}
        </button>
      )}
    </div>
  );
}
function ConfiguredAudioControls({
  studio,
  capabilities,
  operation,
  ...props
}: Omit<ComponentProps<typeof AudioControls>, 'capabilities' | 'operation'> & {
  capabilities?: AudioCapabilities;
  operation?: AudioCapabilities['operations'][number];
  studio: boolean;
}) {
  if (studio && operation === 'speech' && capabilities)
    return <AudioStudioSpeech {...props} capabilities={capabilities} />;
  return capabilities && operation ? (
    <AudioControls {...props} capabilities={capabilities} operation={operation} />
  ) : null;
}
