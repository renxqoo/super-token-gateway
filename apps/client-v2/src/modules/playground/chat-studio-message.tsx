'use client';
import { Pencil, Sparkles } from 'lucide-react';
import { CopyButton } from '../../components/ui/copy-button';
import { useTranslations } from '../../lib/i18n';
import type { PlaygroundModel } from './contract';
import { iconButton } from './fields';
import { ChatMarkdown } from './chat-markdown';
import { useChatStudioLabels } from './chat-studio-labels';

export function ChatStudioMessage({
  model,
  assistant,
  text,
  growing,
  copy,
  onEdit,
  onRegenerate,
  json,
}: {
  model: PlaygroundModel;
  assistant: boolean;
  text: string;
  growing?: boolean;
  copy?: boolean;
  onEdit?: () => void;
  onRegenerate?: () => void;
  json: boolean;
}) {
  const t = useTranslations('playground');
  const labels = useChatStudioLabels();
  if (!assistant)
    return (
      <article className="min-w-0 rounded-2xl bg-surface-low p-4 text-sm leading-relaxed text-foreground">
        <div className="mb-1.5 flex items-center justify-between gap-2 font-mono-tabular text-[11px] text-on-surface-variant">
          {labels('you')}
          {onEdit && (
            <button
              type="button"
              className={iconButton}
              aria-label={t('editMessage')}
              onClick={onEdit}
            >
              <Pencil className="size-3.5" aria-hidden />
            </button>
          )}
        </div>
        <p dir="auto" className="whitespace-pre-wrap wrap-anywhere">
          {text}
        </p>
      </article>
    );
  const output = json ? JSON.stringify({ role: 'assistant', content: text }, null, 2) : text;
  return (
    <article className="min-w-0 space-y-3 text-sm leading-relaxed text-on-surface-variant">
      <div className="flex items-center gap-2.5 font-bold text-foreground">
        <span className="grid size-6 shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground">
          {model.logo ? (
            <img
              src={model.logo}
              className="size-6 rounded-lg bg-surface-low object-contain"
              alt=""
            />
          ) : (
            <Sparkles aria-hidden className="size-3.5" />
          )}
        </span>
        <bdi className="wrap-anywhere">{model.name}</bdi>
      </div>
      <div className="min-w-0 wrap-anywhere [&_a]:text-brand-teal! [&_p_code]:rounded [&_p_code]:bg-surface-low [&_p_code]:px-1.5 [&_p_code]:font-mono-tabular [&_p_code]:text-xs [&_p_code]:text-foreground [&_td]:border-outline-variant! [&_th]:border-outline-variant!">
        {json || (growing && text.length >= 16384) ? (
          <pre dir="auto" className="whitespace-pre-wrap">
            {output}
          </pre>
        ) : (
          <ChatMarkdown text={text} studio highlight={Boolean(copy)} />
        )}
      </div>
      {copy && (
        <div className="flex flex-wrap items-center gap-2 font-mono-tabular text-xs">
          <CopyButton
            value={output}
            label={t('copy')}
            copiedLabel={t('copied')}
            failedLabel={t('copyFailed')}
            className="px-0 hover:text-foreground"
          />
          {onRegenerate && (
            <>
              <span aria-hidden>·</span>
              <button
                type="button"
                className="rounded py-1.5 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                onClick={onRegenerate}
              >
                {t('regenerate')}
              </button>
            </>
          )}
        </div>
      )}
    </article>
  );
}
