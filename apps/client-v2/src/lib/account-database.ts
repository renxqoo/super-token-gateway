'use client';

import { isRecord } from './validation';

interface AccountOwner {
  id: string;
  issuer: string;
}
interface AccountWrite {
  updates: { key: string[]; value: unknown }[];
  compareKey: string[];
  expectedRecordRevision: number;
  removeKeys: string[][];
}
interface DatabaseState {
  epoch: string;
  owner: string | null | undefined;
}
interface AccountCommit extends AccountWrite {
  owner: AccountOwner;
  expectedRevision: number;
  state: DatabaseState;
}

export function accountDatabaseScope(owner: AccountOwner) {
  return JSON.stringify([owner.issuer, owner.id]);
}
function accountKey(owner: AccountOwner, key: string[]) {
  return [owner.issuer, owner.id, ...key];
}

const databaseName = 'oneaster-account';
const storeName = 'private-state';
const lifecycleStore = 'lifecycle';
const lifecycleKey = 'current';
let revision = 0;
let activeOwner: string | null | undefined;
let stateSnapshot: Promise<DatabaseState> | undefined;
const listeners = new Set<(owner: string | null) => void>();

function openDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const request = indexedDB.open(databaseName, 2);
    request.addEventListener(
      'upgradeneeded',
      () => {
        if (!request.result.objectStoreNames.contains(storeName))
          request.result.createObjectStore(storeName, { keyPath: 'key' });
        if (!request.result.objectStoreNames.contains(lifecycleStore))
          request.result.createObjectStore(lifecycleStore);
      },
      { once: true },
    );
    request.addEventListener('error', () => reject(request.error), { once: true });
    let blocked = false;
    request.addEventListener(
      'blocked',
      () => {
        blocked = true;
        reject(new Error('IndexedDB blocked'));
      },
      { once: true },
    );
    request.addEventListener(
      'success',
      () => {
        const database = request.result;
        database.addEventListener('versionchange', () => database.close(), { once: true });
        if (blocked) database.close();
        else resolve(database);
      },
      { once: true },
    );
  });
}

async function transaction<T>(
  name: string,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
) {
  const database = await openDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = database.transaction(name, mode);
      const request = run(tx.objectStore(name));
      tx.addEventListener('complete', () => resolve(request.result), { once: true });
      tx.addEventListener('error', () => reject(tx.error), { once: true });
      tx.addEventListener('abort', () => reject(tx.error), { once: true });
    });
  } finally {
    database.close();
  }
}

function readState(value: unknown): DatabaseState {
  if (value === undefined) return { epoch: '', owner: undefined };
  if (
    isRecord(value) &&
    typeof value.epoch === 'string' &&
    value.epoch &&
    (value.owner === null || typeof value.owner === 'string')
  )
    return { epoch: value.epoch, owner: value.owner };
  return { epoch: '', owner: null };
}

function initializeState() {
  stateSnapshot ??= transaction(lifecycleStore, 'readonly', (store) =>
    store.get(lifecycleKey),
  ).then(readState);
  return stateSnapshot;
}

export function accountDatabaseRevision() {
  return revision;
}

export function subscribeAccountDatabase(listener: (owner: string | null) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function readAccountDatabase(owner: AccountOwner, key: string[]) {
  await initializeState();
  const result: unknown = await transaction(storeName, 'readonly', (store) =>
    store.get(accountKey(owner, key)),
  );
  return isRecord(result) && typeof result.revision === 'number'
    ? { value: result.value, revision: result.revision }
    : undefined;
}

function validWrite(owner: AccountOwner, expectedRevision: number) {
  return (
    expectedRevision === revision &&
    (activeOwner === undefined || activeOwner === accountDatabaseScope(owner))
  );
}

export async function writeAccountDatabase(
  owner: AccountOwner,
  write: AccountWrite,
  expectedRevision: number,
) {
  const snapshot = stateSnapshot;
  if (!snapshot || !validWrite(owner, expectedRevision)) return false;
  const state = await snapshot;
  const database = await openDatabase();
  try {
    if (!validWrite(owner, expectedRevision)) return false;
    return await commitAccountWrite(database, { ...write, owner, expectedRevision, state });
  } finally {
    database.close();
  }
}

function commitAccountWrite(database: IDBDatabase, write: AccountCommit) {
  return new Promise<boolean>((resolve, reject) => {
    const tx = database.transaction([storeName, lifecycleStore], 'readwrite');
    const state = tx.objectStore(lifecycleStore).get(lifecycleKey);
    const result = { saved: false };
    state.addEventListener(
      'success',
      () => {
        const current = readState(state.result);
        if (
          current.epoch !== write.state.epoch ||
          current.owner !== write.state.owner ||
          (current.owner !== undefined && current.owner !== accountDatabaseScope(write.owner))
        )
          return;
        compareAndWrite(tx.objectStore(storeName), write, result);
      },
      { once: true },
    );
    tx.addEventListener('complete', () => resolve(result.saved), { once: true });
    tx.addEventListener('error', () => reject(tx.error), { once: true });
    tx.addEventListener('abort', () => reject(tx.error), { once: true });
  });
}

function compareAndWrite(store: IDBObjectStore, write: AccountCommit, result: { saved: boolean }) {
  const comparison = store.get(accountKey(write.owner, write.compareKey));
  comparison.addEventListener(
    'success',
    () => {
      const value: unknown = comparison.result;
      const prior = isRecord(value) && typeof value.revision === 'number' ? value.revision : 0;
      if (
        !validWrite(write.owner, write.expectedRevision) ||
        prior !== write.expectedRecordRevision
      )
        return;
      for (const update of write.updates)
        store.put({
          key: accountKey(write.owner, update.key),
          owner: accountDatabaseScope(write.owner),
          value: update.value,
          revision: prior + 1,
        });
      for (const key of write.removeKeys) store.delete(accountKey(write.owner, key));
      result.saved = true;
    },
    { once: true },
  );
}

export async function clearAccountDatabase(owner?: AccountOwner) {
  revision++;
  activeOwner = owner ? accountDatabaseScope(owner) : null;
  const keep = activeOwner;
  const clearing = globalThis.navigator?.locks
    ? navigator.locks.request(
        'oneaster-account-lifecycle',
        { signal: AbortSignal.timeout(15000) },
        () => purgeDatabase(keep),
      )
    : Promise.reject(new Error('Web Locks unavailable'));
  stateSnapshot = clearing;
  for (const listener of listeners) listener(keep);
  await clearing;
}

async function purgeDatabase(keep: string | null) {
  const database = await openDatabase();
  try {
    return await new Promise<DatabaseState>((resolve, reject) => {
      const tx = database.transaction([storeName, lifecycleStore], 'readwrite');
      const metadata = tx.objectStore(lifecycleStore);
      const request = metadata.get(lifecycleKey);
      let next: DatabaseState | undefined;
      request.addEventListener(
        'success',
        () => {
          const previous = readState(request.result);
          next =
            keep !== null && previous.owner === keep
              ? previous
              : { epoch: crypto.randomUUID(), owner: keep };
          metadata.put(next, lifecycleKey);
          clearPrivateState(tx.objectStore(storeName), keep);
        },
        { once: true },
      );
      tx.addEventListener(
        'complete',
        () => (next ? resolve(next) : reject(new Error('Missing lifecycle state'))),
        { once: true },
      );
      tx.addEventListener('error', () => reject(tx.error), { once: true });
      tx.addEventListener('abort', () => reject(tx.error), { once: true });
    });
  } finally {
    database.close();
  }
}

function clearPrivateState(store: IDBObjectStore, keep: string | null) {
  const cursor = store.openCursor();
  cursor.addEventListener('success', () => {
    const entry = cursor.result;
    if (!entry) return;
    const value: unknown = entry.value;
    if (!isRecord(value) || value.owner !== keep) entry.delete();
    entry.continue();
  });
}
