'use client';
import { useLayoutEffect, useState, useRef, useMemo } from 'react';
import { useMediaDraftEdit } from './media-draft';
import { prepareReferenceImage, type ReferenceLimits } from './reference-images';
import type { ReferenceSlot } from './reference-field';

interface Selection extends ReferenceLimits {
  files: readonly File[];
  slots?: readonly ReferenceSlot[];
  onChange: (files: File[]) => void;
  onSlotsChange?: (slots: ReferenceSlot[]) => void;
  onPendingChange?: (pending: boolean) => void;
  canSelect: boolean;
  maximum: number;
}

function usePreparation(onPendingChange: Selection['onPendingChange']) {
  const active = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [invalid, setInvalid] = useState(false);
  useLayoutEffect(
    () => () => {
      active.current?.abort();
      active.current = null;
      onPendingChange?.(false);
    },
    [onPendingChange],
  );
  function cancel() {
    active.current?.abort();
    active.current = null;
    setBusy(false);
    onPendingChange?.(false);
    setInvalid(false);
  }
  function start() {
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    onPendingChange?.(true);
    return controller.signal;
  }
  function finish(signal: AbortSignal) {
    if (active.current?.signal !== signal) return;
    active.current = null;
    setBusy(false);
    onPendingChange?.(false);
  }
  return { busy, invalid, cancel, start, finish, setInvalid };
}

export function useReferenceSelection(props: Selection) {
  const { files, slots, onSlotsChange, onChange, maxBytes, maxDimension } = props;
  const editDraft = useMediaDraftEdit();
  const task = usePreparation(props.onPendingChange);
  const selected = useMemo(
    () => slots ?? files.map((file) => ({ name: file.name, file })),
    [slots, files],
  );
  const current = useRef(selected);
  useLayoutEffect(() => {
    current.current = selected;
  }, [selected]);
  function change(next: ReferenceSlot[]) {
    editDraft?.();
    task.cancel();
    if (onSlotsChange) onSlotsChange(next);
    else onChange(next.flatMap(({ file }) => (file ? [file] : [])));
  }
  async function add(filesToAdd: File[], replace?: number) {
    if (!props.canSelect || filesToAdd.length === 0) return;
    editDraft?.();
    task.cancel();
    const count = selected.length + filesToAdd.length - (replace === undefined ? 0 : 1);
    if (count > props.maximum) {
      task.setInvalid(true);
      return;
    }
    const signal = task.start();
    try {
      const prepared = await Promise.all(
        filesToAdd.map((file) => prepareReferenceImage(file, signal, { maxBytes, maxDimension })),
      );
      if (signal.aborted || current.current !== selected) return;
      const next = [...selected];
      const entries = prepared.map((file) => ({ name: file.name, file }));
      next.splice(replace ?? next.length, replace === undefined ? 0 : 1, ...entries);
      change(next);
    } catch {
      if (!signal.aborted) task.setInvalid(true);
    } finally {
      task.finish(signal);
    }
  }
  return { selected, invalid: task.invalid, busy: task.busy, add, change };
}
