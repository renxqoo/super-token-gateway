'use client';

import { useId, useRef, useState, type ReactNode } from 'react';
import { useTranslations } from '../../lib/i18n';
import { PlaygroundScope, type PlaygroundAccess } from './access';
import type { SettingField, PlaygroundModel } from './contract';
import { useTrialAvailability } from './availability';
import {
  resolveChatDraft,
  useChatFormSettings,
  type ChatSettings,
  chatInput,
} from './chat-settings';
import { ChatControls, PromptHistory } from './chat-controls';
import { useChatRequest } from './use-chat-request';
import { responseField } from './media-request';
import { useDraftEstimate } from './chat-metrics';
import { ChatComposer } from './chat-composer';
import { ChatForm } from './chat-content';
import type { ChatFeedback } from './chat-feedback';
import { useChatHistory, useChatPersistence, type ChatSnapshot } from './chat-history';
import { fitChatWindow } from './chat-budget';
import { useChatBudget } from './use-chat-budget';
import { completedHistory, messageText, requestMessages } from './chat-window';
import { WorkspaceResults } from './workspace-views';
import { PlaygroundLayout, TextWorkspaceLoading } from './workspace-layout';

import { ConversationPanel } from './chat-panel';
import { ChatStudio } from './chat-studio';

export interface ChatShell {
  renderNavigation?: (locked: boolean) => ReactNode;
  renderHeader?: (locked: boolean) => ReactNode;
}

interface ChatProps extends ChatShell {
  model: PlaygroundModel;
  settings: ChatSettings;
}

export function TextPlayground(props: ChatProps) {
  return (
    <PlaygroundScope modelId={props.model.id}>
      {(access) => <StoredConversation {...props} access={access} />}
    </PlaygroundScope>
  );
}

function StoredConversation({
  model,
  access,
  settings,
  ...shell
}: ChatProps & { access: PlaygroundAccess }) {
  const t = useTranslations('playground');
  const history = useChatHistory(access.identity, model.id);
  if (access.restoring || history.initial === undefined)
    return (
      <>
        {shell.renderHeader?.(true)}
        <TextWorkspaceLoading />
      </>
    );
  if (history.cleared)
    return (
      <>
        {shell.renderHeader?.(false)}
        <p role="status" className="p-4 text-sm">
          {t('historyCleared')}
        </p>
      </>
    );
  return (
    <Conversation
      {...shell}
      model={model}
      access={access}
      settings={settings}
      initial={history.initial}
      onSave={history.save}
      storageUnavailable={history.unavailable}
    />
  );
}

function useConversation({
  model,
  access,
  settings,
  initial,
  onSave,
  storageUnavailable,
}: {
  model: PlaygroundModel;
  access: PlaygroundAccess;
  settings: ChatSettings;
  initial: ChatSnapshot | null;
  onSave: (snapshot: ChatSnapshot) => void;
  storageUnavailable: boolean | 'conflict';
}) {
  const [draft, setDraft] = useState(initial?.draft ?? '');
  const [conversationId, setConversationId] = useState(
    () => initial?.conversationId ?? crypto.randomUUID(),
  );
  const { beginBudget, finishBudget, isSubmitting, budgetting, setBudgetting, cancelBudget } =
    useChatBudget();
  const baseConfig = useChatFormSettings(model, settings, {
    setDraft: changeDraft,
    restored: initial?.settings,
  });
  const config = {
    ...baseConfig,
    changeSettings: (changes: Parameters<typeof baseConfig.changeSettings>[0]) => {
      cancelBudget();
      baseConfig.changeSettings(changes);
    },
  };
  const availability = useTrialAvailability(model.availability);
  const [failureField, setFailureField] = useState<SettingField>();
  const [feedback, setFeedback] = useState<ChatFeedback | null>(null);
  const submittedText = useRef('');
  const request = useChatRequest(model, access.identity, {
    onFeedback: setFeedback,
    onResponse: (response) => {
      if (response.ok) return;
      setFailureField(responseField(response));
      setDraft((current) => current || submittedText.current);
    },
    snapshot: initial,
  });
  const { messages, sendMessage, status, setMessages, clearError } = request;
  const busy = budgetting || request.recovering || status === 'submitted' || status === 'streaming';
  const blocked = access.restoring || availability.checking;
  useChatPersistence(
    {
      conversationId,
      messages,
      draft,
      settings: config.settingsDraft,
      pending: request.pending,
      requests: request.requests,
    },
    onSave,
  );
  function changeDraft(value: string) {
    cancelBudget();
    setDraft(value);
  }
  function clearFeedback() {
    setFeedback(null);
    setFailureField(undefined);
    submittedText.current = '';
  }
  async function send(value: string, branch = messages, trigger: HTMLElement | null = null) {
    const text = value;
    if (!text.trim() || busy || blocked || isSubmitting() || availability.check()) return;
    const selected = resolveChatDraft(config.settingsDraft, settings);
    if (!selected) {
      setFeedback({ kind: 'status', message: 'invalid' });
      return;
    }
    if (!access.identity) {
      access.requestSignIn(trigger);
      return;
    }
    const controller = beginBudget();
    setFeedback(null);
    setFailureField(undefined);
    const current = {
      id: crypto.randomUUID(),
      role: 'user' as const,
      parts: [{ type: 'text' as const, text }],
    };
    const history = completedHistory(branch, request.requests);
    try {
      const fitted = await fitChatWindow({
        model,
        identity: access.identity,
        messages: [...history, current],
        settings: selected,
        systemPrompt: config.settingsDraft.systemPrompt,
        signal: controller.signal,
      });
      controller.signal.throwIfAborted();
      clearError();
      setMessages(history);
      setDraft('');
      submittedText.current = text;
      setBudgetting(false);
      await sendMessage(current, {
        body: {
          settings: selected,
          systemPrompt: config.settingsDraft.systemPrompt,
          contextMessages: requestMessages(fitted.messages),
        },
      });
    } catch (error_) {
      if (!controller.signal.aborted)
        setFeedback({ kind: 'status', message: budgetFeedback(error_) });
    } finally {
      finishBudget(controller);
    }
  }

  return {
    model,
    input: () => chatInput({ model: model.id, prompt: draft }, config.settingsDraft, settings),
    settings,
    storageUnavailable,
    config,
    busy,
    availability,
    failureField,
    feedback,
    request,
    changeDraft,
    setFeedback,
    clearFeedback,
    send,
    draft,
    cancelBudget,
    blocked,
    setDraft,
    setConversationId,
  };
}

export type ChatSession = ReturnType<typeof useConversation>;

function Conversation(props: Parameters<typeof useConversation>[0] & ChatShell) {
  const session = useConversation(props);
  const {
    model,
    input,
    settings,
    config,
    busy,
    availability,
    failureField,
    request,
    changeDraft,
    setFeedback,
    clearFeedback,
    send,
    draft,
    cancelBudget,
    blocked,
  } = session;
  const errorId = useId();
  const [tab, setTab] = useState('generations');
  const estimate = useDraftEstimate(model, {
    draft,
    systemPrompt: config.settingsDraft.systemPrompt,
    output: resolveChatDraft(config.settingsDraft, settings)?.maxOutputTokens,
    messages: request.messages,
    requests: request.requests,
  });
  function submit(trigger: HTMLElement) {
    if (busy || blocked || !draft.trim()) return;
    setTab('generations');
    void send(draft, request.messages, trigger);
  }
  const submission = { draft, busy, blocked, onSend: submit };
  const composer = { ...submission, onDraft: changeDraft, onStop: stop };
  function startNewChat() {
    session.cancelBudget();
    request.clearSubmission(true);
    request.clearError();
    request.setMessages([]);
    session.setDraft('');
    session.clearFeedback();
    session.setConversationId(crypto.randomUUID());
  }

  function stop() {
    cancelBudget();
    request.stop();
    setFeedback((current) =>
      current?.kind === 'error' ? current : { kind: 'status', message: 'stopped' },
    );
  }
  const standalone = Boolean(props.renderHeader ?? props.renderNavigation);
  const controls = (
    <ChatControls
      standalone={standalone}
      model={model}
      settings={settings}
      config={config}
      busy={busy}
      recovered={availability.recovered}
      field={failureField}
      errorId={errorId}
    />
  );
  if (standalone)
    return (
      <ChatStudio
        session={session}
        controls={controls}
        errorId={errorId}
        composer={composer}
        estimate={estimate}
        renderNavigation={props.renderNavigation}
        renderHeader={props.renderHeader}
        onClear={startNewChat}
      />
    );

  return (
    <PlaygroundLayout
      kind="text"
      busy={busy}
      input={input}
      configuration={
        <ChatForm
          {...submission}
          estimate={estimate}
          onReset={() => {
            config.reset();
            clearFeedback();
            request.clearError();
            availability.clear();
          }}
        >
          {controls}
        </ChatForm>
      }
    >
      <WorkspaceResults
        busy={busy}
        tab={tab}
        onTab={setTab}
        input={input}
        output={() =>
          [...request.messages, ...(request.detachedReply ? [request.detachedReply] : [])].map(
            (message) => ({ role: message.role, content: messageText(message) }),
          )
        }
        history={
          <PromptHistory
            messages={request.messages}
            busy={busy}
            onSelect={(value) => {
              changeDraft(value);
              setTab('generations');
            }}
          />
        }
      >
        <ConversationPanel onClear={startNewChat} session={session} errorId={errorId} />
      </WorkspaceResults>
      <ChatComposer {...composer} />
    </PlaygroundLayout>
  );
}

function budgetFeedback(error: unknown): ChatFeedback['message'] {
  if (error instanceof Error && error.message === 'contextBudget') return 'contextBudget';
  if (error instanceof Error && error.message === 'budgetUnavailable') return 'budgetUnavailable';
  return 'uncertain';
}
