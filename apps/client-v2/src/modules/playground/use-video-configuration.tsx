'use client';
import { useState } from 'react';
import { useContinuedDraft } from './creation-continuation';
import type { CreationConfiguration } from './creation-continuation';
import type {
  PlaygroundRate,
  VideoCapabilities,
  PlaygroundIdentity,
  PlaygroundModel,
} from './contract';
import type { ReferenceSlot } from './reference-field';
import type { PreparedShowcase } from './showcase-manifest';
import { initialVideoDraft, supportsFrameMode, type VideoDraft } from './video-draft';

export function useVideoConfiguration(
  model: PlaygroundModel,
  identity: PlaygroundIdentity | null,
  initial: {
    capabilities?: VideoCapabilities;
    rates?: readonly PlaygroundRate[];
  },
) {
  const continued = useContinuedDraft(model, identity);
  const saved =
    continued.draft?.configuration.kind === 'video' ? continued.draft.configuration : undefined;
  const [storedCapabilities, setCapabilities] = useState(initial.capabilities);
  const [baseCapabilities, setBaseCapabilities] = useState(initial.capabilities);
  const [storedRates, setRates] = useState(initial.rates);
  const { capabilities, rates } =
    baseCapabilities === initial.capabilities
      ? { capabilities: storedCapabilities, rates: storedRates }
      : initial;
  const [first, setFirst] = useState<ReferenceSlot[]>(saved?.first ?? []);
  const [motion, setMotion] = useState<ReferenceSlot | undefined>(() => saved?.motion);
  const [last, setLast] = useState<ReferenceSlot[]>(saved?.last ?? []);
  const [requireLast, setRequireLast] = useState(false);
  const [animate, setAnimate] = useState(saved?.animate ?? capabilities?.text === false);
  const [draft, setDraft] = useState<VideoDraft>(() =>
    saved
      ? {
          resolution: saved.resolution,
          aspect: saved.aspect,
          duration: saved.duration,
          fixed: saved.fixed,
          audio: saved.audio,
        }
      : initialVideoDraft(model, capabilities),
  );
  function changeMode(value: boolean, both = false) {
    setAnimate(value);
    setRequireLast(both);
  }
  function update(values: Partial<VideoDraft>) {
    setDraft((previous) => ({ ...previous, ...values }));
  }
  function onPrepared(prepared: PreparedShowcase) {
    if (
      prepared.capabilities.kind !== 'video' ||
      (prepared.recipe.operation !== 'video.text-to-video' &&
        prepared.recipe.operation !== 'video.image-to-video')
    )
      throw new Error('Incompatible recipe');
    const { recipe } = prepared;
    setBaseCapabilities(initial.capabilities);
    setCapabilities(prepared.capabilities);
    setRates(prepared.rates);
    setAnimate(recipe.operation === 'video.image-to-video');
    const slot = (role: string) =>
      recipe.references.flatMap((item, index) =>
        item.role === role
          ? [{ name: prepared.files[index].name, file: prepared.files[index] }]
          : [],
      );
    setMotion(undefined);
    setFirst(slot('first_frame'));
    setLast(slot('last_frame'));
    setDraft({
      resolution: recipe.settings.resolution,
      duration: recipe.settings.durationSeconds,
      aspect: 'aspectRatio' in recipe.settings ? (recipe.settings.aspectRatio ?? '') : '',
      fixed: 'cameraFixed' in recipe.settings ? recipe.settings.cameraFixed : undefined,
      audio: recipe.settings.generateAudio,
    });
  }
  function captureDraft() {
    return () => {
      setBaseCapabilities(baseCapabilities);
      setCapabilities(capabilities);
      setRates(rates);
      setDraft(draft);
      setAnimate(animate);
      setFirst(first);
      setLast(last);
      setMotion(motion);
    };
  }
  function onReset() {
    setMotion(undefined);
    setFirst([]);
    setLast([]);
    setRequireLast(false);
    setAnimate(capabilities?.text === false);
    setDraft(initialVideoDraft(model, capabilities));
  }
  const readConfiguration = (): CreationConfiguration => ({
    kind: 'video',
    ...draft,
    animate,
    first,
    last,
    motion,
  });
  return {
    capabilities,
    rates,
    motion,
    setMotion,
    first,
    setFirst,
    last,
    setLast,
    animate,
    requireLast: requireLast && supportsFrameMode(capabilities),
    setAnimate: changeMode,
    draft,
    update,
    workspace: {
      initialPrompt: continued.draft?.prompt,
      initialSource: continued.draft?.source,
      continuationExpired: continued.expired,
      continuationUnavailable: Boolean(continued.nonce && !continued.draft),
      readConfiguration,
      onPrepared,
      captureDraft,
      onReset,
    },
  };
}
