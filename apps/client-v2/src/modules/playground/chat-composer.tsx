'use client';

import { ArrowUp, Paperclip, Square } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { cn } from '../../lib/cn';
import { useTranslations } from '../../lib/i18n';
import { maxText } from './contract';
import { useChatStudioLabels } from './chat-studio-labels';
export interface ComposerProps {
  draft: string;
  onDraft: (value: string) => void;
  busy: boolean;
  onSend: (trigger: HTMLElement) => void;
  blocked: boolean;
}

function submitOnEnter(
  event: React.KeyboardEvent<HTMLTextAreaElement>,
  send: ComposerProps['onSend'],
) {
  if (
    event.key === 'Enter' &&
    !event.shiftKey &&
    !event.nativeEvent.isComposing &&
    event.keyCode !== 229
  ) {
    event.preventDefault();
    if (!event.repeat) send(event.currentTarget);
  }
}

export function ChatComposer({
  draft,
  onDraft,
  busy,
  blocked,
  onSend,
  onStop,
  studio,
}: ComposerProps & { onStop: () => void; studio?: { estimate: string | null } }) {
  const t = useTranslations('playground');
  return (
    <div
      className={cn(
        'flex shrink-0 items-end gap-2 transition-shadow',
        studio
          ? 'flex-wrap rounded-2xl bg-card p-3 shadow-sm focus-within:ring-2 focus-within:ring-ring'
          : 'mt-3 rounded-[20px] bg-white/[0.075] p-2 ring-1 ring-inset ring-white/10 focus-within:ring-white/45',
      )}
    >
      {studio && <TextAttachment draft={draft} onDraft={onDraft} disabled={busy || blocked} />}
      <textarea
        aria-label={t('message')}
        maxLength={maxText}
        rows={1}
        placeholder={t('messagePlaceholder')}
        value={draft}
        onChange={(event) => onDraft(event.target.value)}
        onKeyDown={(event) => submitOnEnter(event, onSend)}
        className={cn(
          'max-h-32 min-w-0 flex-1 resize-none bg-transparent text-sm leading-5 outline-none [field-sizing:content]',
          studio
            ? 'min-h-9 py-2 text-foreground placeholder:text-outline'
            : 'min-h-10 px-2.5 py-2.5 text-white placeholder:text-white/50',
        )}
      />
      {studio?.estimate && (
        <span
          className="self-center font-mono-tabular text-xs text-on-surface-variant max-sm:order-last max-sm:w-full"
          title={t('contextEstimate')}
        >
          ≈ <bdi>{studio.estimate}</bdi>
        </span>
      )}
      {busy ? (
        <button
          type="button"
          onClick={onStop}
          className={cn(
            'inline-flex min-h-10 max-w-[55%] shrink-0 items-center gap-1.5 rounded-full px-4 text-xs font-semibold focus-visible:outline-2',
            studio
              ? 'bg-primary text-primary-foreground focus-visible:outline-ring'
              : 'bg-white text-obsidian focus-visible:outline-white',
          )}
        >
          <Square className="size-3 shrink-0 fill-current" aria-hidden />
          {t('stopObserving')}
        </button>
      ) : (
        <button
          type="button"
          onClick={(event) => onSend(event.currentTarget)}
          disabled={blocked || !draft.trim()}
          className={cn(
            'inline-flex shrink-0 items-center gap-1.5 rounded-full px-4 text-xs font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed',
            studio
              ? 'min-h-9 bg-primary text-primary-foreground hover:bg-primary-hover focus-visible:outline-ring disabled:opacity-60'
              : 'min-h-10 bg-white text-obsidian hover:bg-white/90 focus-visible:outline-white disabled:bg-white/70',
          )}
        >
          {t('send')} <ArrowUp className="size-4" aria-hidden />
        </button>
      )}
    </div>
  );
}

function TextAttachment({
  draft,
  onDraft,
  disabled,
}: Pick<ComposerProps, 'draft' | 'onDraft'> & { disabled: boolean }) {
  const t = useChatStudioLabels();
  const file = useRef<HTMLInputElement>(null);
  const pending = useRef<{ reader: FileReader; draft: string } | null>(null);
  const [invalid, setInvalid] = useState(false);
  useLayoutEffect(() => {
    const active = pending.current;
    if (active && (disabled || active.draft !== draft)) active.reader.abort();
  }, [draft, disabled]);
  useLayoutEffect(() => () => pending.current?.reader.abort(), []);
  function insert(input: File) {
    pending.current?.reader.abort();
    if (!/\.(txt|md|json|log|csv)$/i.test(input.name) || input.size > maxText * 4) {
      setInvalid(true);
      return;
    }
    const next = new FileReader();
    pending.current = { reader: next, draft };
    next.addEventListener('error', () => setInvalid(true), { once: true });
    next.addEventListener(
      'load',
      () => {
        const body = next.result;
        if (
          typeof body !== 'string' ||
          !body.trim() ||
          body.includes('\u0000') ||
          body.includes('\uFFFD')
        ) {
          setInvalid(true);
          return;
        }
        const combined = draft ? `${draft}\n${body}` : body;
        if (combined.length > maxText) {
          setInvalid(true);
          return;
        }
        setInvalid(false);
        onDraft(combined);
      },
      { once: true },
    );
    next.readAsText(input);
  }
  return (
    <>
      <input
        type="file"
        hidden
        disabled={disabled}
        ref={file}
        accept=".md,.txt,.log,.csv,.json"
        onChange={(event) => {
          const input = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (input) insert(input);
        }}
      />
      <button
        type="button"
        className="grid size-9 shrink-0 place-items-center rounded-lg text-on-surface-variant hover:bg-surface-low focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-40"
        disabled={disabled}
        aria-label={t('attach')}
        title={t('attach')}
        onClick={() => file.current?.click()}
      >
        <Paperclip aria-hidden className="size-4" />
      </button>
      {invalid && (
        <p role="alert" className="order-last w-full text-xs text-destructive">
          {t('invalidFile')}
        </p>
      )}
    </>
  );
}
