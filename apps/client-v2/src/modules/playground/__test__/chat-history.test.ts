import { act, renderHook, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';
import { parseChatSnapshot } from '../chat-history-schema';
import { useChatHistory, type ChatSnapshot } from '../chat-history';

const readAccount = vi.hoisted(() => vi.fn());
const writeAccount = vi.hoisted(() => vi.fn());
const databaseState = vi.hoisted(() => ({
  revision: 0,
  listeners: new Set<(owner: string | null) => void>(),
}));
vi.mock('../../../lib/account-database', () => ({
  accountDatabaseRevision: () => databaseState.revision,
  accountDatabaseScope: () => 'owner',
  subscribeAccountDatabase: (listener: (owner: string | null) => void) => {
    databaseState.listeners.add(listener);
    return () => {
      databaseState.listeners.delete(listener);
    };
  },
  readAccountDatabase: readAccount,
  writeAccountDatabase: writeAccount,
}));

beforeEach(() => {
  databaseState.revision = 0;
  databaseState.listeners.clear();
  readAccount.mockReset().mockReturnValue(Promise.resolve());
  writeAccount.mockReset().mockResolvedValue(true);
});

function privateSnapshot(): ChatSnapshot {
  return {
    conversationId: '00000000-0000-4000-8000-000000000099',
    messages: [],
    draft: 'Retired private draft',
    settings: { maxOutputTokens: '1024', temperature: '', reasoningEffort: '', systemPrompt: '' },
  };
}

function clearSameOwner() {
  databaseState.revision++;
  for (const listener of databaseState.listeners) listener('owner');
}

test('a queued draft cannot inherit a later account lifecycle before its first write', async () => {
  const identity = { id: '42', issuer: 'https://core.example' };
  const { result } = renderHook(() => useChatHistory(identity, 'published/chat'));
  await waitFor(() => expect(result.current.initial).toBeNull());
  await act(async () => {
    result.current.save(privateSnapshot());
    clearSameOwner();
    await Promise.resolve();
  });
  expect(writeAccount).not.toHaveBeenCalled();
});

test('an invalidated in-flight save does not retry old private content under a new lifecycle', async () => {
  const pending = Promise.withResolvers<boolean>();
  writeAccount.mockReturnValueOnce(pending.promise);
  const identity = { id: '42', issuer: 'https://core.example' };
  const { result } = renderHook(() => useChatHistory(identity, 'published/chat'));
  await waitFor(() => expect(result.current.initial).toBeNull());
  act(() => result.current.save(privateSnapshot()));
  await waitFor(() => expect(writeAccount).toHaveBeenCalledOnce());
  await act(async () => {
    clearSameOwner();
    pending.resolve(false);
    await pending.promise;
  });
  expect(writeAccount).toHaveBeenCalledOnce();
  expect(result.current.unavailable).toBe(false);
  act(() => result.current.save({ ...privateSnapshot(), draft: 'Current authenticated draft' }));
  await waitFor(() => expect(writeAccount).toHaveBeenCalledTimes(2));
});

test('a save called after unmount cannot enqueue new private state', async () => {
  const identity = { id: '42', issuer: 'https://core.example' };
  const { result, unmount } = renderHook(() => useChatHistory(identity, 'published/chat'));
  await waitFor(() => expect(result.current.initial).toBeNull());
  unmount();
  await act(async () => {
    result.current.save(privateSnapshot());
    await Promise.resolve();
  });
  expect(writeAccount).not.toHaveBeenCalled();
});

const model = 'published/chat';
function legacySnapshot(unfinished = false) {
  const messages = Array.from({ length: 21 }, (_, index) => [
    {
      id: `user-${index + 1}`,
      role: 'user',
      parts: [{ type: 'text', text: `Question(${index + 1})` }],
    },
    {
      id: `assistant-${index + 1}`,
      role: 'assistant',
      parts: [{ type: 'text', text: `Answer(${index + 1})` }],
    },
  ]).flat();
  const requests = Array.from({ length: 21 }, (_, index) => ({
    original: {
      intentId: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      requestId: `request_${index + 1}`,
      model,
      path: '/pg/chat/completions',
      createdAt: 1000 + index,
      payload: JSON.stringify({
        messages: messages.slice(0, index * 2 + 1),
        systemPrompt: `Prior instruction(${index + 1})`,
      }),
    },
    userMessageId: `user-${index + 1}`,
    unfinished: index === 20 && unfinished,
  }));
  return {
    schemaVersion: 1,
    revision: 5,
    conversationId: '00000000-0000-4000-8000-000000000099',
    draft: 'Unsent question',
    settings: {
      maxOutputTokens: '1024',
      temperature: '',
      reasoningEffort: '',
      systemPrompt: 'Current instruction',
    },
    messages,
    pending: requests[20],
    requests,
  };
}

test('legacy request bodies cannot retain messages removed from the saved 20-turn window', () => {
  const parsed = parseChatSnapshot(legacySnapshot(), model);
  expect(parsed?.messages).toHaveLength(40);
  expect(parsed?.requests).toHaveLength(20);
  expect(JSON.stringify(parsed)).not.toContain('Question(1)');
  expect(JSON.stringify(parsed)).not.toContain('Answer(1)');
  expect(JSON.stringify(parsed)).not.toContain('Prior instruction');
  expect(parsed?.messages[0].id).toBe('user-2');
  expect(parsed?.messages.at(-1)?.id).toBe('assistant-21');
  expect(parsed?.pending?.original).toEqual({
    intentId: '00000000-0000-4000-8000-000000000021',
    requestId: 'request_21',
    model,
    path: '/pg/chat/completions',
    createdAt: 1020,
  });
});

test('metadata-only snapshots preserve 20 completed turns plus the unfinished turn and its recovery ID', () => {
  const saved = legacySnapshot(true);
  saved.messages.pop();
  const metadata = JSON.parse(
    JSON.stringify(saved, (key, value) => (key === 'payload' ? undefined : value)),
  );
  metadata.schemaVersion = 2;
  const parsed = parseChatSnapshot(metadata, model);
  expect(parsed?.messages).toHaveLength(41);
  expect(parsed?.requests).toHaveLength(21);
  expect(parsed?.messages[0].id).toBe('user-1');
  expect(parsed?.messages.at(-1)?.id).toBe('user-21');
  expect(parsed?.pending?.unfinished).toBe(true);
  expect(parsed?.pending?.original.requestId).toBe('request_21');
  expect(JSON.stringify(parsed)).not.toContain('payload');
});

test('a late StrictMode history load cannot replace the active snapshot and abort its recovery', async () => {
  const stale = Promise.withResolvers<{ value: string; revision: number }>();
  const latest = legacySnapshot();
  const older = { ...legacySnapshot(), draft: 'Older private draft' };
  older.conversationId = '00000000-0000-4000-8000-000000000098';
  let pointers = 0;
  readAccount.mockImplementation((_identity, key: string[]) => {
    if (key.at(-1) === 'active') {
      pointers++;
      return pointers === 1
        ? stale.promise
        : Promise.resolve({ value: latest.conversationId, revision: 5 });
    }
    return Promise.resolve({
      value: key.at(-1) === latest.conversationId ? latest : older,
      revision: 5,
    });
  });
  const identity = { id: '42', issuer: 'https://core.example' };
  const { result } = renderHook(() => useChatHistory(identity, model), { wrapper: StrictMode });
  await waitFor(() => expect(result.current.initial?.draft).toBe('Unsent question'));
  await act(async () => {
    stale.resolve({ value: older.conversationId, revision: 4 });
    await stale.promise;
  });
  expect(result.current.initial?.draft).toBe('Unsent question');
  expect(result.current.initial?.conversationId).toBe(latest.conversationId);
});

test.each([1, 2])(
  'schema %s does not count a stopped partial as complete when a newer request replaced pending',
  (schemaVersion) => {
    const saved = { ...legacySnapshot(), schemaVersion };
    saved.requests[19].unfinished = true;
    const parsed = parseChatSnapshot(saved, model);
    expect(parsed?.messages).toHaveLength(40);
    expect(parsed?.messages[0].id).toBe('user-1');
    expect(parsed?.messages.at(-1)?.id).toBe('assistant-21');
    expect(parsed?.requests).toHaveLength(20);
    expect(parsed?.requests?.every((request) => !request.unfinished)).toBe(true);
    expect(JSON.stringify(parsed)).not.toContain('Question(20)');
    expect(JSON.stringify(parsed)).not.toContain('Answer(20)');
    expect(JSON.stringify(parsed)).not.toContain('payload');
  },
);
