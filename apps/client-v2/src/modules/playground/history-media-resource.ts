import { fetchPlaygroundHistoryAsset } from './history-client';
import type { HistoryAsset, HistoryScope } from './history-contract';

export interface HistoryMediaSource {
  id: string;
  generationId: string;
  asset: HistoryAsset;
  key: string;
  kind: 'image' | 'video' | 'audio' | 'text';
}
export interface HistoryMediaState {
  phase: 'idle' | 'loading' | 'ready' | 'error';
  url?: string;
  text?: string;
  error?: unknown;
}
interface Entry {
  source: HistoryMediaSource;
  state: HistoryMediaState;
  users: number;
  controller?: AbortController;
}
interface Resource {
  scope: HistoryScope;
  entries: Map<string, Entry>;
  listeners: Set<() => void>;
  snapshot: Map<string, HistoryMediaState>;
}
const idle: HistoryMediaState = { phase: 'idle' };

export function historyMediaSource(generationId: string, asset: HistoryAsset): HistoryMediaSource {
  let kind: HistoryMediaSource['kind'] = 'image';
  if ('type' in asset) kind = asset.type;
  else if (asset.role === 'audio_input') kind = 'audio';
  else if (asset.role === 'motion_reference') kind = 'video';
  return {
    id: `${generationId}:${asset.key}`,
    generationId,
    asset,
    kind,
    key: JSON.stringify([generationId, asset]),
  };
}

export function createHistoryMediaResource(scope: HistoryScope) {
  const resource: Resource = {
    scope,
    entries: new Map(),
    listeners: new Set(),
    snapshot: new Map(),
  };
  return {
    getSnapshot: () => resource.snapshot,
    getState: (source: HistoryMediaSource) => {
      const entry = resource.entries.get(source.id);
      return entry?.source.key === source.key ? entry.state : idle;
    },
    subscribe: (listener: () => void) => {
      resource.listeners.add(listener);
      return () => {
        resource.listeners.delete(listener);
      };
    },
    acquire: (source: HistoryMediaSource) => acquire(resource, source),
    cancel: () => {
      for (const entry of resource.entries.values()) release(entry);
      resource.entries.clear();
      publish(resource);
    },
  };
}

function publish(resource: Resource) {
  resource.snapshot = new Map([...resource.entries].map(([id, entry]) => [id, entry.state]));
  for (const listener of resource.listeners) listener();
}
function release(entry: Entry) {
  entry.controller?.abort();
  if (entry.state.url) URL.revokeObjectURL(entry.state.url);
}
function acquire(resource: Resource, source: HistoryMediaSource) {
  let entry = resource.entries.get(source.id);
  if (entry && entry.source.key !== source.key) {
    release(entry);
    resource.entries.delete(source.id);
    entry = undefined;
  }
  if (!entry) {
    entry = { source, state: idle, users: 0 };
    resource.entries.set(source.id, entry);
  }
  entry.users++;
  if (
    (entry.state.phase === 'idle' || entry.state.phase === 'error') &&
    source.asset.availability === 'available'
  )
    load(resource, entry);
  const acquired = entry;
  let active = true;
  return () => {
    if (!active || resource.entries.get(source.id) !== acquired) return;
    active = false;
    acquired.users--;
    if (acquired.users > 0) return;
    release(acquired);
    resource.entries.delete(source.id);
    publish(resource);
  };
}
function load(resource: Resource, entry: Entry) {
  const controller = new AbortController();
  entry.controller = controller;
  entry.state = { phase: 'loading' };
  publish(resource);
  void fetchPlaygroundHistoryAsset(resource.scope, entry.source.generationId, {
    asset: entry.source.asset,
    signal: controller.signal,
  })
    .then(async (blob) => {
      const text = entry.source.kind === 'text' ? await blob.text() : undefined;
      if (controller.signal.aborted || resource.entries.get(entry.source.id) !== entry) return null;
      entry.state = { phase: 'ready', url: URL.createObjectURL(blob), text };
      entry.controller = undefined;
      publish(resource);
      return null;
    })
    .catch((error: unknown) => {
      if (controller.signal.aborted || resource.entries.get(entry.source.id) !== entry) return;
      entry.state = { phase: 'error', error };
      entry.controller = undefined;
      publish(resource);
    });
}
