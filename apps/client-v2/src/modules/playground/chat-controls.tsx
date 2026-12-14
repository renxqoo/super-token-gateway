'use client';

import type { UIMessage } from 'ai';
import { messageText } from './chat-window';
import { RotateCcw } from 'lucide-react';
import { cn } from '../../lib/cn';
import { useTranslations } from '../../lib/i18n';
import { type SettingField, settingLabels, type PlaygroundModel } from './contract';
import { StudioChatSettings } from './chat-studio-settings';
import { ChatSettingsPanel, type ChatSettings, type useChatFormSettings } from './chat-settings';
import { FieldFeedback, iconButton } from './fields';

export function ChatHeader({
  available,
  busy,
  canClear,
  onClear,
}: {
  available: boolean;
  busy: boolean;
  canClear: boolean;
  onClear: () => void;
}) {
  const t = useTranslations('playground');
  return (
    <div className="mb-4 flex shrink-0 items-center gap-2">
      <h3 className="sr-only">{t('conversation')}</h3>
      {available && (
        <span className="inline-flex items-center gap-2 rounded-full bg-white/[0.09] px-3.5 py-1 text-xs font-medium text-tertiary-container">
          <span className="size-2 rounded-full bg-current" aria-hidden />
          {t('ready')}
        </span>
      )}
      {canClear && (
        <button
          type="button"
          className={cn(iconButton, 'ms-auto text-white/70 hover:bg-white/10 hover:text-white')}
          title={t('newChat')}
          aria-label={t('newChat')}
          disabled={busy}
          onClick={onClear}
        >
          <RotateCcw className="size-4" />
        </button>
      )}
    </div>
  );
}

export function ChatControls({
  standalone,
  model,
  settings,
  config,
  busy,
  recovered,
  field,
  errorId,
}: {
  standalone?: boolean;
  model: PlaygroundModel;
  settings: ChatSettings;
  config: ReturnType<typeof useChatFormSettings>;
  busy: boolean;
  recovered: boolean;
  field?: SettingField;
  errorId: string;
}) {
  const t = useTranslations('playground');
  const { applyExample, settingsDraft, changeSettings, presetSkipped } = config;
  const reference = Boolean(model.availability);
  const Panel = standalone ? StudioChatSettings : ChatSettingsPanel;
  return (
    <div className="space-y-4">
      <FieldFeedback.Provider
        value={field ? { label: t(settingLabels[field]), id: errorId } : null}
      >
        <Panel
          settings={settings}
          supportsTools={model.supportsTools}
          draft={settingsDraft}
          onChange={changeSettings}
          disabled={busy}
          reference={reference}
        />
      </FieldFeedback.Provider>
      {model.presets?.length ? (
        <div className="flex flex-wrap gap-2">
          {model.presets.map((example) => (
            <button
              className="text-start text-xs wrap-anywhere underline focus-visible:outline-2"
              type="button"
              key={example.key}
              onClick={() => applyExample(example)}
            >
              {example.title}
            </button>
          ))}
        </div>
      ) : null}
      {(recovered || presetSkipped) && (
        <p role="status" className="text-xs">
          {t(presetSkipped ? 'presetSkipped' : 'rechecked')}
        </p>
      )}
    </div>
  );
}

export function PromptHistory({
  messages,
  busy,
  onSelect,
}: {
  messages: UIMessage[];
  busy: boolean;
  onSelect: (value: string) => void;
}) {
  const t = useTranslations('playground');
  const prompts = messages.filter((message) => message.role === 'user');
  return (
    <div className="space-y-3">
      {prompts.length === 0 && <p className="p-4 text-sm text-white/70">{t('historyEmpty')}</p>}
      {prompts.toReversed().map((message) => (
        <button
          type="button"
          key={message.id}
          disabled={busy}
          onClick={() => onSelect(messageText(message))}
          className="block w-full rounded-xl bg-white/[0.06] p-4 text-start text-sm whitespace-pre-wrap wrap-anywhere hover:bg-white/10 focus-visible:outline-2"
        >
          {messageText(message)}
        </button>
      ))}
    </div>
  );
}
