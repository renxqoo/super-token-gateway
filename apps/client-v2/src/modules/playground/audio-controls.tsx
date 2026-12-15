'use client';

import { SpeechPanel } from './speech-panel';
import { Switch } from '../../components/ui/switch';
import { useTranslations } from '../../lib/i18n';
import { useMediaDraftEdit } from './media-draft';
import { audioInputAccept, validAudioInput } from './audio-input';
import { Choice, control, PromptField, Settings } from './fields';
import type { AudioCapabilities } from './contract';

import type { AudioDraft } from './audio-draft';

export function AudioControls({
  operation,
  local,
  capabilities,
  voices,
  draft,
  update,
  file,
  missingFile,
  onFile,
  invalid,
  onInvalid,
}: {
  operation: AudioCapabilities['operations'][number];
  local?: boolean;
  capabilities: AudioCapabilities;
  voices: readonly { label: string; value: string }[];
  draft: AudioDraft;
  update: (values: Partial<AudioDraft>) => void;
  file?: File;
  missingFile?: string;
  onFile: (file?: File) => void;
  invalid: boolean;
  onInvalid: (invalid: boolean) => void;
}) {
  const t = useTranslations('playground');
  const editDraft = useMediaDraftEdit();
  function select(files: File[]) {
    editDraft?.();
    if (files.length !== 1 || !files[0] || !validAudioInput(files[0])) {
      onInvalid(true);
      return;
    }
    onInvalid(false);
    onFile(files[0]);
  }
  if (operation === 'transcribe' || operation === 'translate')
    return (
      <>
        <div
          className="grid gap-2 rounded border border-dashed p-3"
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault();
            select(Array.from(event.dataTransfer.files));
          }}
        >
          <label className="grid gap-2 text-xs">
            {t('audioFile')}
            <input
              type="file"
              accept={audioInputAccept}
              aria-invalid={invalid}
              onChange={(event) => {
                select(Array.from(event.currentTarget.files ?? []));
                event.currentTarget.value = '';
              }}
            />
          </label>
          {file && (
            <div className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 flex-1 truncate">{file.name}</span>
              <button
                type="button"
                className="text-xs underline"
                onClick={() => {
                  editDraft?.();
                  onFile();
                }}
              >
                {t('remove', { name: file.name })}
              </button>
            </div>
          )}
          {missingFile && (
            <p role="alert" className="text-xs text-destructive">
              {missingFile}: {t('historyReferenceRequired')}
            </p>
          )}
          {invalid && (
            <p role="alert" className="text-xs text-destructive">
              {t('invalidFile')}
            </p>
          )}
        </div>
        {operation === 'transcribe' && (
          <label className="grid gap-2 text-xs">
            {t('language')}
            <input
              type="text"
              className={control}
              maxLength={capabilities.fieldLimits?.language}
              value={draft.language}
              onChange={(event) => update({ language: event.target.value })}
            />
          </label>
        )}
      </>
    );
  if (operation === 'music')
    return <MusicControls draft={draft} update={update} capabilities={capabilities} />;
  return <SpeechPanel {...{ capabilities, voices, draft, update, local }} />;
}

function MusicControls({
  capabilities,
  draft,
  update,
}: {
  capabilities: AudioCapabilities;
  draft: AudioDraft;
  update: (values: Partial<AudioDraft>) => void;
}) {
  const t = useTranslations('playground');
  return (
    <>
      <PromptField
        label={t('musicStyle')}
        placeholder={t('musicStyle')}
        value={draft.style}
        onChange={(value) => update({ style: value })}
        maxLength={capabilities.fieldLimits?.style}
        compact
      />
      <PromptField
        label={t('musicLyrics')}
        placeholder={t('musicLyrics')}
        value={draft.lyrics}
        onChange={(value) => update({ lyrics: value })}
        maxLength={capabilities.fieldLimits?.lyrics}
      />
      <Settings>
        {capabilities.musicVersions?.length ? (
          <Choice
            label={t('musicVersion')}
            value={draft.musicVersion}
            onChange={(value) => update({ musicVersion: value })}
            options={capabilities.musicVersions.map((value) => ({ value }))}
          />
        ) : null}
        <label
          className={
            capabilities.musicVersions?.length
              ? 'grid gap-2 text-xs'
              : 'col-span-2 grid gap-2 text-xs'
          }
        >
          {t('musicTitle')}
          <input
            className={control}
            maxLength={capabilities.fieldLimits?.title}
            value={draft.title}
            onChange={(event) => update({ title: event.target.value })}
          />
        </label>
        {(['customMode', 'instrumental'] as const).map((field) => (
          <div
            key={field}
            className="col-span-2 flex items-center justify-between gap-2 rounded-xl bg-surface-low px-4 py-2 text-xs font-semibold sm:col-span-1"
          >
            {t(field)}
            <Switch
              aria-label={t(field)}
              checked={draft[field]}
              onCheckedChange={(checked) => update({ [field]: checked })}
            />
          </div>
        ))}
      </Settings>
    </>
  );
}
