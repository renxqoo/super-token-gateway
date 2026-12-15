'use client';

import type { PreparedShowcase } from './showcase-manifest';
import type { CreationConfiguration } from './creation-continuation';
import type { CreationSource } from './creation-source';
import { PlaybackContext } from './speech-panel';
import { ImageExportContext } from './image-export';
import { Fragment, useContext, type ReactNode } from 'react';
import { useTranslations } from '../../lib/i18n';
import type { PlaygroundAccess } from './access';
import type { PlaygroundValue } from '../model-content';
import { useReferenceSettings } from './reference-settings';
import {
  draftOnly,
  maxText,
  isSettingField,
  type AudioCapabilities,
  type MediaKind,
  type VisualCapabilities,
  type PlaygroundMediaProps,
  type PlaygroundPresentation,
  type PlaygroundExample,
} from './contract';
import { FieldFeedback, PromptField } from './fields';
import type { MediaOptions } from './media-request';
import { MediaDraftEdit, MediaDraftForm } from './media-draft';
import { AudioStudio } from './audio-studio';
import { MediaResults } from './media-results';
import type { RestoredGeneration } from './audio-history-detail';
import { MediaActionBar } from './media-action-bar';
import { CreationWorkspace } from './creation-workspace';
import { CreationTask } from './creation-task';
import { fieldFeedback, resumeVideo } from './media-workspace-helpers';
import { PlaygroundConfiguration, PlaygroundLayout } from './workspace-layout';
import { useWorkspaceLabels } from './workspace-labels';
import { useMediaWorkspace } from './use-media-workspace';

export interface MediaWorkspaceProps extends PlaygroundMediaProps, PlaygroundPresentation {
  kind: MediaKind;
  capabilities?: VisualCapabilities;
  initialSource?: CreationSource;
  continuationUnavailable?: boolean;
  continuationExpired?: boolean;
  readConfiguration?: () => CreationConfiguration;
  onPrepared?: (value: PreparedShowcase) => void;
  access: PlaygroundAccess;
  controls?: ReactNode;
  mode?: ReactNode;
  maxLength?: number;
  minLength?: number;
  initialPrompt?: string;
  canGenerate?: boolean;
  configurationUnavailable?: boolean;
  promptRequired?: boolean;
  audioOperation?: AudioCapabilities['operations'][number];
  onReset?: () => void;
  captureDraft?: () => () => void;
  options?: () => MediaOptions;
  priceMicro?: string;
  onReferenceChange?: (name: string, value: PlaygroundValue | undefined) => void;
  onExample?: (example: PlaygroundExample) => boolean;
  onHistoryReuse?: (generation: RestoredGeneration, example: PlaygroundExample) => boolean | void;
  onUseImage?: (file: File) => void;
}

function executionProps(props: MediaWorkspaceProps) {
  if (props.presentation === 'creation' || !draftOnly(props.model)) return props;
  return { ...props, options: undefined, configurationUnavailable: false };
}

export function MediaWorkspace(props: MediaWorkspaceProps) {
  const workspace = executionProps(props);
  const state = useMediaWorkspace(workspace);
  const { examples, kind, onUseImage } = props;
  const {
    creation,
    promptInput,
    tab,
    setTab,
    task,
    request,
    editDraft,
    scope,
    restoreHistory,
    applyPrompt,
    applyTemplate,
  } = state;
  const { input, controls } = useWorkspaceInput(props, state);
  const restoring = creation && !task;
  const notice = workspaceNotice(state, restoring);
  const locked = request.pending || request.hasVideo || request.hasRecovery;
  if (kind === 'audio' && props.renderHeader)
    return (
      <AudioStudio
        props={workspace}
        state={state}
        controls={controls}
        prompt={<MediaPrompt props={workspace} state={state} />}
        status={
          <MediaSettingsStatus
            model={props.model}
            empty={!controls}
            availability={state.availability}
          />
        }
      />
    );
  const configuration = (
    <MediaConfiguration
      props={workspace}
      state={state}
      notice={notice}
      restoring={restoring}
      controls={controls}
    />
  );
  return (
    <MediaDraftEdit.Provider value={editDraft}>
      {creation && props.renderHeader?.(locked, state.topUp, state.retainLogin)}
      {creation ? (
        <CreationWorkspace
          standalone={Boolean(props.renderHeader)}
          restoring={props.access.restoring}
          showExample={!task && !request.pending && request.items.length === 0}
          locked={Boolean(task) && locked}
          configuration={configuration}
          modelName={props.model.name}
          model={props.model}
          capabilities={props.capabilities}
          examples={examples}
          kind={kind}
          prompt={promptInput}
          onApply={applyTemplate}
          cancelApply={state.cancelApply}
          preparing={state.preparing}
          applyError={state.applyError}
          tab={tab}
          onTab={setTab}
          scope={scope}
        >
          <CreationTask
            animation={props.animation}
            task={task}
            request={request}
            kind={kind}
            error={state.requestError}
            onPrompt={applyPrompt}
            onUseImage={onUseImage}
          />
        </CreationWorkspace>
      ) : (
        <PlaygroundLayout
          configuration={configuration}
          busy={request.pending || props.access.restoring}
          input={input}
          kind={kind}
        >
          <MediaResults
            input={input}
            kind={kind}
            tone={kind === 'image' ? 'light' : 'dark'}
            examples={examples}
            items={request.items}
            pending={request.pending}
            restoring={props.access.restoring}
            scope={scope}
            tab={tab}
            onTab={setTab}
            onPrompt={applyPrompt}
            onReuse={kind === 'audio' ? restoreHistory : undefined}
            onUseImage={onUseImage}
          />
        </PlaygroundLayout>
      )}
    </MediaDraftEdit.Provider>
  );
}

function MediaConfiguration({
  props,
  controls,
  state,
  notice,
  restoring,
}: {
  props: MediaWorkspaceProps;
  controls: ReactNode;
  state: ReturnType<typeof useMediaWorkspace>;
  notice: string | false;
  restoring: boolean;
}) {
  const { model, access, kind, mode, options, renderNavigation } = props;
  const {
    t,
    resetRevision,
    availability,
    submit,
    request,
    errorId,
    error,
    canSubmit,
    amount,
    reset,
    submitGeneration,
    creation,
  } = state;
  const creationMessages = useTranslations();
  const playback = useContext(PlaybackContext);
  const imageExport = useContext(ImageExportContext);
  const speech = props.audioOperation === 'speech';
  const previewOnly = kind === 'audio' && draftOnly(model);
  const locked = request.pending || request.hasVideo || request.hasRecovery;
  return (
    <MediaDraftForm onSubmit={submitGeneration}>
      <PlaygroundConfiguration
        title={t(kind)}
        model={model}
        modelControl={renderNavigation?.(locked)}
      >
        <DraftContinuationNotice
          unavailable={props.continuationUnavailable}
          expired={props.continuationExpired}
          configurationUnavailable={props.configurationUnavailable}
        />
        {mode}
        <MediaPrompt props={props} state={state} />
        {creation && state.undo && (
          <div className="flex items-center justify-between gap-3 text-xs text-on-surface-variant">
            <p role="status">{creationMessages('creation.templateApplied')}</p>
            <button
              type="button"
              className="min-h-8 rounded px-1 text-brand-secondary hover:underline focus-visible:outline-2"
              onClick={state.undoTemplate}
            >
              {creationMessages('creation.undoTemplate')}
            </button>
          </div>
        )}
        <FieldFeedback.Provider
          value={fieldFeedback(creation ? undefined : request.field, errorId, t)}
        >
          <Fragment key={resetRevision}>{controls}</Fragment>
        </FieldFeedback.Provider>
      </PlaygroundConfiguration>
      <MediaActionBar
        status={
          !creation && (
            <MediaSettingsStatus model={model} empty={!controls} availability={availability} />
          )
        }
        error={error}
        errorId={errorId}
        notice={notice}
        request={{ pending: request.pending, stop: request.stop, restoring }}
        amount={amount}
        canSubmit={canSubmit && !request.hasRecovery}
        checking={availability.checking}
        submit={submit}
        onReset={() => {
          reset();
          imageExport?.reset();
          playback?.setRate(1);
        }}
        detail={creation ? undefined : { kind, priceMicro: props.priceMicro, speech, previewOnly }}
        onResume={resumeVideo(request, access.identity)}
        onDiscard={request.discardVideo}
        showTopUp={Boolean(!props.renderHeader && options && access.identity)}
        onTopUp={state.topUp}
        creation={creation}
        submitting={!request.hasVideo}
      />
    </MediaDraftForm>
  );
}

function MediaPrompt({
  props,
  state,
}: {
  props: MediaWorkspaceProps;
  state: ReturnType<typeof useMediaWorkspace>;
}) {
  const labels = useWorkspaceLabels();
  const { kind, audioOperation, maxLength = maxText, promptRequired = true } = props;
  const { fileOnly, t, prompt, request, promptInput } = state;
  if (fileOnly) return null;
  const music = audioOperation === 'music';
  return (
    <PromptField
      kind={state.creation ? undefined : kind}
      displayLabel={!state.creation && kind === 'audio' && !music ? labels('script') : undefined}
      label={t(kind === 'audio' && !music ? 'text' : 'prompt')}
      placeholder={music ? labels('musicPrompt') : t(`${kind}Prompt`)}
      value={prompt}
      onChange={state.applyPrompt}
      maxLength={maxLength}
      recent={request.items[0]?.prompt}
      required={promptRequired}
      inputRef={promptInput}
    />
  );
}
function MediaSettingsStatus({
  model,
  empty,
  availability,
}: {
  model: PlaygroundMediaProps['model'];
  empty: boolean;
  availability: ReturnType<typeof useMediaWorkspace>['availability'];
}) {
  const labels = useWorkspaceLabels();
  const t = useTranslations('playground');
  if (!model.catalogUnavailable && !draftOnly(model) && !(empty && model.availability)) return null;
  return (
    <div role="status" className="min-w-28 flex-1 text-xs leading-5 text-on-surface-variant">
      {model.catalogUnavailable
        ? t('preflight')
        : labels(draftOnly(model) ? 'previewOnly' : 'noSettings')}
      {model.catalogUnavailable && (
        <button
          type="button"
          className="min-h-8 shrink-0 rounded-md px-2 font-semibold text-foreground underline focus-visible:outline-2 disabled:opacity-50"
          disabled={availability.checking}
          onClick={availability.retry}
        >
          {t('retry')}
        </button>
      )}
    </div>
  );
}

function DraftContinuationNotice({
  unavailable,
  expired,
  configurationUnavailable,
}: {
  unavailable?: boolean;
  expired?: boolean;
  configurationUnavailable?: boolean;
}) {
  const t = useTranslations();
  return (
    <>
      {unavailable && (
        <p role="status" className="text-xs text-on-surface-variant">
          {t(expired ? 'creation.draftExpired' : 'creation.draftUnavailable')}
        </p>
      )}
      {configurationUnavailable && (
        <p role="alert" className="text-xs text-destructive">
          {t('creation.recipeUnavailable')}
        </p>
      )}
    </>
  );
}

function workspaceNotice(state: ReturnType<typeof useMediaWorkspace>, restoring: boolean) {
  const { request } = state;
  if (!restoring || !request.hasRecovery) return state.notice;
  const { error } = request;
  return state.t(error === 'notFound' || error === 'signInAgain' ? error : 'uncertain');
}
function useWorkspaceInput(
  props: MediaWorkspaceProps,
  state: ReturnType<typeof useMediaWorkspace>,
) {
  const native = Boolean(props.controls && (props.capabilities ?? props.options));
  const reference = useReferenceSettings({
    fields: native ? [] : props.model.referenceFields,
    specifications: props.model.referenceVideoSpecifications,
    preset: state.selectedPreset,
    revision: state.resetRevision,
    onChange: props.onReferenceChange,
  });
  function input() {
    const options = props.options?.();
    const operation = options?.operation;
    const files = options?.files?.map(({ name, type, size }) => ({ name, type, size }));
    return {
      model: props.model.id,
      operation,
      prompt: state.fileOnly ? undefined : state.prompt,
      settings: native
        ? Object.fromEntries(
            Object.entries(options?.fields ?? {}).filter(([name]) => isSettingField(name)),
          )
        : reference.parameters(),
      files: files?.length ? files : undefined,
    };
  }

  return { input, controls: native ? props.controls : reference.controls };
}
