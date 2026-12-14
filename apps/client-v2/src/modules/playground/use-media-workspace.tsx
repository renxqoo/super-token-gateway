'use client';

import { useId, useReducer, useRef, useState } from 'react';
import { useTranslations } from '../../lib/i18n';
import { useTrialAvailability } from './availability';
import { draftOnly, maxText, type PlaygroundExample } from './contract';
import { useMediaRequest } from './media-request';
import { useMediaDraftCancellation } from './media-draft';
import type { RestoredGeneration } from './audio-history-detail';
import type { CreationSubmission } from './creation-task';
import {
  applyMediaPreset,
  canSubmitGeneration,
  invalidMediaPrompt,
  mediaNotice,
  restoredExample,
  trialError,
  useHistoryScope,
  useMediaPrice,
} from './media-workspace-helpers';
import { useMediaSubmission } from './use-media-submission';
import { useCreationDraft } from './use-creation-draft';
import type { MediaWorkspaceProps } from './media-workspace';

function useMediaPrompt({
  audioOperation,
  initialPrompt,
}: Pick<MediaWorkspaceProps, 'audioOperation' | 'initialPrompt'>) {
  const [draft, setPrompt] = useState(initialPrompt ?? '');
  const promptInput = useRef<HTMLTextAreaElement>(null);
  const fileOnly = audioOperation === 'transcribe' || audioOperation === 'translate';
  return { prompt: fileOnly ? '' : draft, setPrompt, fileOnly, promptInput };
}

export function useMediaWorkspace(props: MediaWorkspaceProps) {
  const {
    model,
    presentation = 'detail',
    captureDraft,
    priceMicro,
    kind,
    access,
    maxLength = maxText,
    minLength = 1,
    initialSource,
    readConfiguration,
    onPrepared,
    canGenerate = true,
    configurationUnavailable,
    promptRequired = true,
    onReset,
    options,
    onReferenceChange,
    onExample,
    onHistoryReuse,
  } = props;
  const t = useTranslations('playground');
  const creation = presentation === 'creation';
  const studio = useTranslations('studio');
  const { prompt, setPrompt, fileOnly, promptInput } = useMediaPrompt(props);
  const [tab, setTab] = useState('generations');
  const [presetSkipped, setPresetSkipped] = useState(false);
  const [selectedPreset, setSelectedPreset] = useState<PlaygroundExample>();
  const [resetRevision, refreshControls] = useReducer((revision: number) => revision + 1, 0);
  const availability = useTrialAvailability(model.availability, creation);
  const submit = useRef<HTMLButtonElement>(null);
  const [task, setTask] = useState<CreationSubmission>();
  const request = useMediaRequest(kind, model, { owner: access.identity, creation });
  const prepareDraft = useMediaDraftCancellation(() => {
    if (!creation) request.cancelDraft();
  });
  const draft = useCreationDraft({
    model,
    kind,
    enabled: creation,
    identity: access.identity,
    prompt,
    setPrompt,
    preset: selectedPreset,
    setPreset: setSelectedPreset,
    skipped: presetSkipped,
    setSkipped: setPresetSkipped,
    input: promptInput,
    cancel: prepareDraft,
    cancelReferencePreparation: refreshControls,
    capture: captureDraft,
    read: readConfiguration,
    initialSource,
    onPrepared,
  });
  const editDraft = draft.edit;
  const invalidPrompt = invalidMediaPrompt(prompt, { minLength, maxLength });
  const error = trialError(
    invalidPrompt ? 'invalid' : (availability.error ?? (creation ? null : request.error)),
    { studio, t, field: creation ? undefined : request.field },
  );
  function restoreHistory(generation: RestoredGeneration) {
    const example = restoredExample(generation);
    if (!example) return;
    draft.clear();
    applyPrompt(example.prompt);
    setSelectedPreset(example);
    setPresetSkipped(
      applyMediaPreset(
        { generation, example },
        { options, onHistoryReuse, onExample, onReferenceChange },
      ),
    );
  }
  const canSubmit = canSubmitGeneration({
    prompt,
    promptRequired,
    access,
    unavailable: creation ? model.availability === 'unavailable' : draftOnly(model),
    configurationUnavailable,
    canGenerate: (canGenerate || (creation && model.availability === 'unknown')) && !invalidPrompt,
    hasVideo: request.hasVideo,
  });
  function applyPrompt(value: string) {
    editDraft();
    setPrompt(value);
    if (!creation) setTab('generations');
  }
  function reset() {
    editDraft();
    setPrompt('');
    draft.clear();
    availability.clear();
    setPresetSkipped(false);
    setSelectedPreset(undefined);
    refreshControls();
    request.clearError();
    onReset?.();
  }
  const submitGeneration = useMediaSubmission({
    canSubmit,
    request,
    availability,
    options,
    access,
    submit,
    retain: () => draft.retain('login'),
    source: draft.source,
    model,
    prompt,
    creation,
    setTask,
    setTab,
  });
  return {
    fileOnly,
    ...creationActions(draft),
    requestError: trialError(request.error, { studio, t, field: request.field }),
    t,
    creation,
    prompt,
    tab,
    setTab,
    selectedPreset,
    resetRevision,
    availability,
    submit,
    promptInput,
    task,
    request,
    editDraft,
    errorId: useId(),
    error,
    notice: mediaNotice({ presetSkipped, recovered: availability.recovered }, t),
    scope: useHistoryScope(model, kind, access.identity),
    restoreHistory,
    canSubmit,
    amount: useMediaPrice(priceMicro),
    applyPrompt,
    reset,
    submitGeneration,
  };
}

function creationActions(draft: ReturnType<typeof useCreationDraft>) {
  return {
    preparing: draft.preparing,
    applyError: draft.applyError,
    cancelApply: draft.cancel,
    topUp: draft.topUp,
    retainLogin: () => draft.retain('login'),
    undo: draft.undo,
    applyTemplate: draft.apply,
    undoTemplate: draft.restore,
  };
}
