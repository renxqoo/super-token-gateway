'use client';

import { Fragment, useContext, type ReactNode } from 'react';
import { Eraser, LoaderCircle, Square, Volume2 } from 'lucide-react';
import { useFormattingLocale, useTranslations } from '../../lib/i18n';
import { FieldFeedback } from './fields';
import { maxText } from './contract';
import { MediaDraftEdit, MediaDraftForm } from './media-draft';
import { fieldFeedback, resumeVideo } from './media-workspace-helpers';
import type { MediaWorkspaceProps } from './media-workspace';
import type { useMediaWorkspace } from './use-media-workspace';
import { PlaybackContext } from './speech-panel';
import { AudioStudioResults } from './audio-studio-results';
import { AudioStudioHistory } from './audio-studio-history';
import { useAudioStudioLabels } from './audio-studio-labels';

type AudioState = ReturnType<typeof useMediaWorkspace>;
interface AudioStudioProps {
  props: MediaWorkspaceProps;
  state: AudioState;
  controls: ReactNode;
  prompt: ReactNode;
  status: ReactNode;
}
export function AudioStudio({ props, state, controls, prompt, status }: AudioStudioProps) {
  const creation = useTranslations('creation');
  const { request, t } = state;
  const locked = request.pending || request.hasVideo || request.hasRecovery;
  const resume = resumeVideo(request, props.access.identity);
  const playback = useContext(PlaybackContext);
  const copy = useAudioStudioLabels();
  const limit = props.maxLength ?? maxText;
  const count = new Intl.NumberFormat(useFormattingLocale()).format(
    Array.from(state.prompt).length,
  );
  return (
    <MediaDraftEdit.Provider value={state.editDraft}>
      {props.renderHeader?.(locked, state.topUp)}
      <div className="mx-auto grid max-w-[1232px] items-stretch gap-5 p-3 text-foreground sm:p-6 lg:grid-cols-[392px_minmax(0,1fr)]">
        <section
          aria-label={creation('configuration')}
          className="flex min-w-0 flex-col rounded-[24px] bg-card p-5 shadow-[0_8px_30px_rgba(15,23,42,0.05)]"
        >
          <MediaDraftForm onSubmit={state.submitGeneration}>
            <fieldset
              disabled={request.pending}
              className="grid min-w-0 flex-1 content-start gap-4"
            >
              {props.renderNavigation?.(locked)}
              {props.mode}
              <FieldFeedback.Provider value={fieldFeedback(request.field, state.errorId, t)}>
                <Fragment key={state.resetRevision}>{controls}</Fragment>
              </FieldFeedback.Provider>
              {!state.fileOnly && (
                <div className="relative">
                  <span className="pointer-events-none absolute end-8 top-0 max-w-1/2 truncate font-mono-tabular text-[11px] text-muted-foreground">
                    {count} / {copy('count', { count: limit })}
                  </span>
                  {prompt}
                </div>
              )}
              {status}
            </fieldset>
            <div className="mt-4 grid min-w-0 gap-3 border-t border-divider pt-4 text-[12.5px]">
              {state.notice && <p role="status">{state.notice}</p>}
              {state.error && (
                <p role="alert" id={state.errorId} className="text-destructive">
                  {state.error}
                </p>
              )}
              {resume && !request.pending && (
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={resume}
                    className="text-brand-teal underline focus-visible:outline-2"
                  >
                    {t('recoverOriginal')}
                  </button>
                  <button
                    type="button"
                    onClick={request.discardVideo}
                    className="underline focus-visible:outline-2"
                  >
                    {t('discardVideo')}
                  </button>
                </div>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2 text-on-surface-variant">
                <span>
                  {state.amount
                    ? t('estimate', { amount: state.amount })
                    : t('estimateUnavailable')}
                </span>
                <button
                  type="button"
                  disabled={request.pending}
                  onClick={() => {
                    state.reset();
                    playback?.setRate(1);
                  }}
                  className="inline-flex items-center gap-1.5 text-xs hover:underline focus-visible:outline-2 disabled:opacity-50"
                >
                  <Eraser aria-hidden className="size-3.5" />
                  {t('reset')}
                </button>
              </div>
              <AudioSubmit
                state={state}
                speech={props.audioOperation === 'speech'}
                executable={Boolean(props.options)}
              />
            </div>
          </MediaDraftForm>
        </section>
        <div className="flex min-w-0 flex-col gap-5">
          <AudioStudioResults model={props.model} examples={props.examples} state={state} />
          <AudioStudioHistory scope={state.scope} onReuse={state.restoreHistory} />
        </div>
      </div>
    </MediaDraftEdit.Provider>
  );
}
function AudioSubmit({
  state,
  speech,
  executable,
}: {
  state: AudioState;
  speech: boolean;
  executable: boolean;
}) {
  const copy = useAudioStudioLabels();
  const { request, availability, t, submit, canSubmit } = state;
  const style =
    'inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-full bg-primary px-4 py-2 text-[13.5px] font-semibold text-primary-foreground shadow-sm transition-all hover:bg-primary-hover focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50';
  if (request.pending)
    return (
      <button type="button" className={style} onClick={request.stop}>
        <Square aria-hidden className="size-4" />
        {t('stopObserving')}
      </button>
    );
  return (
    <button
      type="submit"
      ref={submit}
      className={style}
      disabled={!executable || !canSubmit || request.hasRecovery || availability.checking}
      aria-busy={availability.checking}
    >
      {availability.checking ? (
        <LoaderCircle aria-hidden className="size-4 motion-safe:animate-spin" />
      ) : (
        <Volume2 aria-hidden className="size-[18px]" />
      )}
      {speech ? copy('synthesize') : t('generate')}
    </button>
  );
}
