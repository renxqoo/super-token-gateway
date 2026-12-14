'use client';
import { useEffect, useRef, type FormEvent, type RefObject } from 'react';
import type { useTrialAvailability } from './availability';
import type { PlaygroundAccess } from './access';
import type { PlaygroundModel } from './contract';
import type { CreationSource } from './creation-source';
import type { MediaOptions, useMediaRequest } from './media-request';
import type { CreationSubmission } from './creation-task';
import { freezeMediaOptions } from './media-workspace-helpers';

interface SubmissionContext {
  canSubmit: boolean;
  request: ReturnType<typeof useMediaRequest>;
  availability: ReturnType<typeof useTrialAvailability>;
  options?: () => MediaOptions;
  access: PlaygroundAccess;
  submit: RefObject<HTMLButtonElement | null>;
  retain: () => string | undefined;
  source?: CreationSource;
  model: PlaygroundModel;
  prompt: string;
  creation: boolean;
  setTask: (task: CreationSubmission) => void;
  setTab: (tab: string) => void;
}
export function useMediaSubmission(context: SubmissionContext) {
  const locked = useRef(false);
  const positioning = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (positioning.current !== null) cancelAnimationFrame(positioning.current);
    },
    [],
  );
  return function submitGeneration(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const { request, availability, options, access } = context;
    if (
      !context.canSubmit ||
      locked.current ||
      request.pending ||
      request.hasRecovery ||
      availability.checking ||
      availability.check() ||
      !options
    )
      return;
    if (!access.identity) {
      access.requestSignIn(context.submit.current, context.retain);
      return;
    }
    locked.current = true;
    const frozen = freezeMediaOptions({ ...options(), creationSource: context.source });
    if (context.creation)
      context.setTask({ model: { ...context.model }, prompt: context.prompt, options: frozen });
    if (!context.creation) context.setTab('generations');
    if (context.creation && window.matchMedia('(max-width: 1023px)').matches)
      positioning.current = requestAnimationFrame(() =>
        document
          .getElementById('creation-task')
          ?.scrollIntoView({ block: 'start', behavior: 'smooth' }),
      );
    void request.run(access.identity, context.prompt, frozen).finally(() => {
      locked.current = false;
    });
  };
}
