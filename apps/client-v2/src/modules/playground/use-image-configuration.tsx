'use client';
import { useState } from 'react';
import { useContinuedDraft } from './creation-continuation';
import type { CreationConfiguration } from './creation-continuation';
import type {
  ImageCapabilities,
  PlaygroundIdentity,
  PlaygroundModel,
  PlaygroundRate,
} from './contract';
import type { PlaygroundValue } from '../model-content';
import type { ReferenceSlot } from './reference-field';
import type { PreparedShowcase } from './showcase-manifest';
import { initialImageDraft } from './image-draft';
import { settingName } from './settings-values';

export function useImageConfiguration(
  model: PlaygroundModel,
  identity: PlaygroundIdentity | null,
  initial: { capabilities?: ImageCapabilities; rates?: readonly PlaygroundRate[] },
) {
  const continued = useContinuedDraft(model, identity);
  const saved =
    continued.draft?.configuration.kind === 'image' ? continued.draft.configuration : undefined;
  const [storedCapabilities, setCapabilities] = useState(initial.capabilities);
  const [baseCapabilities, setBaseCapabilities] = useState(initial.capabilities);
  const capabilities =
    baseCapabilities === initial.capabilities ? storedCapabilities : initial.capabilities;
  const [storedRates, setRates] = useState(initial.rates);
  const rates = baseCapabilities === initial.capabilities ? storedRates : initial.rates;
  const [slots, setSlots] = useState<ReferenceSlot[]>(saved?.slots ?? []);
  const [editing, setEditing] = useState(saved?.editing ?? capabilities?.text === false);
  const [draft, setDraft] = useState(() =>
    saved
      ? { resolution: saved.resolution, aspect: saved.aspect }
      : initialImageDraft(model, capabilities),
  );
  function update(changes: Partial<typeof draft>) {
    setDraft((previous) => ({ ...previous, ...changes }));
  }
  function referenceChange(name: string, value: PlaygroundValue | undefined) {
    if (settingName(name) === 'resolution')
      update({ resolution: typeof value === 'string' ? value : '' });
    if (settingName(name) === 'aspectRatio')
      update({ aspect: typeof value === 'string' ? value : '' });
  }
  function onPrepared(prepared: PreparedShowcase) {
    if (prepared.capabilities.kind !== 'image' || !prepared.recipe.operation.startsWith('image.'))
      throw new Error('Incompatible recipe');
    const { settings } = prepared.recipe;
    setBaseCapabilities(initial.capabilities);
    setCapabilities(prepared.capabilities);
    setRates(prepared.rates);
    setEditing(prepared.recipe.operation === 'image.edit');
    setSlots(prepared.files.map((file) => ({ name: file.name, file })));
    setDraft({
      resolution: settings.resolution,
      aspect: 'aspectRatio' in settings ? (settings.aspectRatio ?? null) : null,
    });
  }
  function captureDraft() {
    return () => {
      setBaseCapabilities(baseCapabilities);
      setCapabilities(capabilities);
      setRates(rates);
      setDraft(draft);
      setEditing(editing);
      setSlots(slots);
    };
  }
  function onReset() {
    setSlots([]);
    setEditing(capabilities?.text === false);
    setDraft(initialImageDraft(model, capabilities));
  }
  const readConfiguration = (): CreationConfiguration => ({
    kind: 'image',
    ...draft,
    editing,
    slots,
  });
  return {
    capabilities,
    rates,
    draft,
    update,
    slots,
    setSlots,
    editing,
    setEditing,
    referenceChange,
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
