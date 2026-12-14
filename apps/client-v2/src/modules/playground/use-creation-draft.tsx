'use client';
import { useRef, useState, type RefObject } from 'react';
import { useRouter } from '../../lib/navigation';
import { usePublicQueryClient } from '../../lib/query';
import {
  creationContinuationHref,
  rememberCreationReturn,
  useCreationContinuation,
} from './creation-continuation';
import type { CreationConfiguration } from './creation-continuation';
import { creationEvent, emitCreationEvent, type CreationSource } from './creation-source';
import {
  prepareShowcase,
  ShowcasePreparationError,
  type PreparedShowcase,
} from './showcase-manifest';
import type { MediaKind, PlaygroundExample, PlaygroundIdentity, PlaygroundModel } from './contract';

interface Props {
  model: PlaygroundModel;
  kind: MediaKind;
  enabled: boolean;
  identity: PlaygroundIdentity | null;
  prompt: string;
  setPrompt: (value: string) => void;
  preset?: PlaygroundExample;
  setPreset: (value?: PlaygroundExample) => void;
  skipped: boolean;
  setSkipped: (value: boolean) => void;
  input: RefObject<HTMLTextAreaElement | null>;
  cancel: () => AbortSignal;
  cancelReferencePreparation?: () => void;
  capture?: () => () => void;
  read?: () => CreationConfiguration;
  initialSource?: CreationSource;
  onPrepared?: (prepared: PreparedShowcase) => void;
}
export function useCreationDraft(props: Props) {
  const queryClient = usePublicQueryClient();
  const [source, setSource] = useState(props.initialSource);
  const [undo, setUndo] = useState<{
    prompt: string;
    source?: CreationSource;
    preset?: PlaygroundExample;
    skipped: boolean;
    restore?: () => void;
  }>();
  const [preparing, setPreparing] = useState<string>();
  const [applyError, setApplyError] = useState<string>();
  const active = useRef<AbortSignal | null>(null);
  const memory = useCreationContinuation();
  const router = useRouter();
  function edit() {
    setUndo(undefined);
    setApplyError(undefined);
    setPreparing(undefined);
    setSource((value) => (value ? { ...value, modified: true } : value));
    return props.cancel();
  }
  async function apply(example: PlaygroundExample) {
    if (example.showcase?.usage !== 'remix' || !props.onPrepared) return false;
    props.cancelReferencePreparation?.();
    const signal = props.cancel();
    active.current = signal;
    setPreparing(example.key);
    setApplyError(undefined);
    try {
      const prepared = await prepareShowcase(props.model, example.showcase, {
        signal,
        queryClient,
      });
      signal.throwIfAborted();
      if (prepared.capabilities.kind !== props.kind)
        throw new ShowcasePreparationError('recipeUnavailable');
      const saved = {
        prompt: props.prompt,
        source,
        preset: props.preset,
        skipped: props.skipped,
        restore: props.capture?.(),
      };
      props.onPrepared(prepared);
      setUndo(saved);
      props.setPrompt(prepared.recipe.prompt);
      setSource(prepared.source);
      props.setPreset(undefined);
      props.setSkipped(false);
      emitCreationEvent(creationEvent('recipe_applied', prepared.source));
      return true;
    } catch (error) {
      if (!signal.aborted)
        setApplyError(error instanceof ShowcasePreparationError ? error.code : 'referenceFailed');
      return false;
    } finally {
      if (active.current === signal) setPreparing(undefined);
    }
  }
  function restore() {
    if (!undo) return;
    props.cancelReferencePreparation?.();
    props.cancel();
    props.setPrompt(undo.prompt);
    setSource(undo.source);
    props.setPreset(undo.preset);
    undo.restore?.();
    setUndo(undefined);
    props.setSkipped(undo.skipped);
    props.input.current?.focus();
  }
  function retain(purpose: 'login' | 'billing') {
    let target: string | undefined;
    if (props.enabled && props.read && memory) {
      const draft = {
        model: { id: props.model.id, slug: props.model.slug, locale: props.model.locale },
        prompt: props.prompt,
        configuration: props.read(),
        source,
      };
      const nonce = memory.begin(draft, props.identity, purpose);
      if (nonce) target = creationContinuationHref(draft, nonce);
    }
    if (target) rememberCreationReturn(target);
    return target;
  }
  function topUp() {
    const target = retain('billing');
    router.push(
      target ? `/console/billing?creationReturn=${encodeURIComponent(target)}` : '/console/billing',
    );
  }
  return {
    source,
    undo,
    preparing,
    applyError,
    apply,
    restore,
    retain,
    topUp,
    edit,
    clear: () => setSource(undefined),
    cancel: () => {
      props.cancel();
      setPreparing(undefined);
      setApplyError(undefined);
    },
  };
}
