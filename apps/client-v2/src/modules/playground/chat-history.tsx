'use client';

import type { UIMessage } from 'ai';
import { useEffect, useRef, useState } from 'react';
import {
  accountDatabaseRevision,
  accountDatabaseScope,
  readAccountDatabase,
  subscribeAccountDatabase,
  writeAccountDatabase,
} from '../../lib/account-database';
import type { PlaygroundIdentity } from './contract';
import type { ChatDraft } from './chat-settings';
import { conversationWindow, messageText } from './chat-window';
import type { SubmissionRecord } from './request-recovery';
import { parseChatSnapshot } from './chat-history-schema';
import { isRecord } from '../../lib/validation';

export interface PendingChat {
  original: SubmissionRecord;
  userMessageId: string;
  unfinished: boolean;
}

export interface ChatSnapshot {
  conversationId: string;
  messages: UIMessage[];
  draft: string;
  settings: ChatDraft;
  pending?: PendingChat;
  requests?: PendingChat[];
}

export function useChatHistory(identity: PlaygroundIdentity | null, model: string) {
  const [initial, setInitial] = useState<ChatSnapshot | null | undefined>(
    identity ? undefined : null,
  );
  const [unavailable, setUnavailable] = useState<boolean | 'conflict'>(false);
  const [cleared, setCleared] = useState(false);
  const state = useRef({
    revision: accountDatabaseRevision(),
    active: '',
    recordRevision: 0,
    serialized: '',
    mounted: true,
    queue: Promise.resolve<unknown>(null),
  });
  const prefix = ['playground:text', model];
  useEffect(() => {
    let loading = true;
    const { current } = state;
    current.mounted = true;
    current.revision = accountDatabaseRevision();
    const unsubscribe = subscribeAccountDatabase((owner) => {
      if (identity && owner === accountDatabaseScope(identity)) {
        current.revision = accountDatabaseRevision();
        current.serialized = '';
        return;
      }
      current.revision = -1;
      if (current.mounted && identity) setCleared(true);
    });
    if (identity)
      void (async () => {
        try {
          const active = await readAccountDatabase(identity, ['playground:text', model, 'active']);
          const id = active?.value;
          const stored =
            typeof id === 'string'
              ? (await readAccountDatabase(identity, ['playground:text', model, id]))?.value
              : undefined;
          const saved = parseChatSnapshot(stored, model);
          if (loading && current.mounted && current.revision === accountDatabaseRevision()) {
            current.active = saved?.conversationId ?? '';
            current.recordRevision = active?.revision ?? 0;
            current.serialized = restoredSerialization(saved, stored);
            setInitial(saved);
          }
        } catch {
          if (loading && current.mounted) {
            setUnavailable(true);
            setInitial(null);
          }
        }
      })();
    return () => {
      loading = false;
      current.mounted = false;
      unsubscribe();
    };
  }, [identity, model]);
  function save(snapshot: ChatSnapshot) {
    if (!identity || !state.current.mounted || state.current.revision !== accountDatabaseRevision())
      return;
    const { current } = state;
    const content = snapshotContent(snapshot);
    const serialized = JSON.stringify(content);
    if (serialized === current.serialized) return;
    current.serialized = serialized;
    const previous = current.active;
    const epoch = current.revision;
    current.active = snapshot.conversationId;
    current.queue = current.queue
      .then(async () => {
        if (
          current.active !== snapshot.conversationId ||
          current.revision !== epoch ||
          epoch !== accountDatabaseRevision()
        )
          return null;
        const record = { ...content, schemaVersion: 2, revision: current.recordRevision + 1 };
        const saved = await writeAccountDatabase(
          identity,
          {
            updates: [
              { key: [...prefix, snapshot.conversationId], value: record },
              { key: [...prefix, 'active'], value: snapshot.conversationId },
            ],
            compareKey: [...prefix, 'active'],
            expectedRecordRevision: current.recordRevision,
            removeKeys:
              previous && previous !== snapshot.conversationId ? [[...prefix, previous]] : [],
          },
          epoch,
        );
        if (saved) current.recordRevision++;
        else if (epoch === current.revision) {
          current.revision = -1;
          if (current.mounted) setUnavailable('conflict');
        }
        return null;
      })
      .catch(() => {
        if (current.mounted) setUnavailable(true);
        return null;
      });
  }
  return { initial, unavailable, cleared, save };
}

function restoredSerialization(snapshot: ChatSnapshot | null, stored: unknown) {
  return snapshot && isRecord(stored) && stored.schemaVersion === 2
    ? JSON.stringify(snapshotContent(snapshot))
    : '';
}

function snapshotContent(snapshot: ChatSnapshot) {
  const messages = conversationWindow(snapshot.messages, snapshot.pending, snapshot.requests);
  const retained = (request: PendingChat) =>
    messages.some((message) => message.id === request.userMessageId && message.role === 'user');
  return {
    conversationId: snapshot.conversationId,
    draft: snapshot.draft,
    settings: snapshot.settings,
    pending:
      snapshot.pending && retained(snapshot.pending)
        ? requestReference(snapshot.pending)
        : undefined,
    requests: snapshot.requests?.filter(retained).map(requestReference),
    messages: messages.map((message) => ({
      id: message.id,
      role: message.role,
      parts: [{ type: 'text', text: messageText(message) }],
    })),
  };
}

function requestReference(request: PendingChat): PendingChat {
  const { intentId, requestId, model, path, createdAt } = request.original;
  return {
    original: { intentId, requestId, model, path, createdAt },
    userMessageId: request.userMessageId,
    unfinished: request.unfinished,
  };
}

export function useChatPersistence(snapshot: ChatSnapshot, save: (snapshot: ChatSnapshot) => void) {
  useEffect(() => {
    save(snapshot);
  }, [snapshot, save]);
}
