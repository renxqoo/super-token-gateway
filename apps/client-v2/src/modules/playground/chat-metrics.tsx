'use client';

import type { UIMessage } from 'ai';
import { Info } from 'lucide-react';
import { formatMicroCreditsPlain, formatQuoteUsd, isDecimalInteger } from '../../lib/credits';
import { useFormattingLocale, useTranslations } from '../../lib/i18n';
import { isRecord } from '../../lib/validation';
import { estimateInput } from './chat-budget';
import type { PlaygroundModel } from './contract';
import { completedHistory, requestMessages } from './chat-window';
import type { PendingChat } from './chat-history';
import { useWorkspaceLabels } from './workspace-labels';

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function estimateUsd(
  model: PlaygroundModel,
  locale: string,
  usage: { input: number; output: number },
) {
  const matching = model.chatRates?.filter(
    ({ contextRange }) =>
      !contextRange ||
      (usage.input > contextRange.minExclusive &&
        (contextRange.maxInclusive === undefined || usage.input <= contextRange.maxInclusive)),
  );
  const quote = matching?.length === 1 ? matching[0] : null;
  if (
    !quote ||
    !isDecimalInteger(quote.inputPricePerMillion) ||
    !isDecimalInteger(quote.outputPricePerMillion)
  )
    return null;
  const microMillions =
    BigInt(usage.input) * BigInt(quote.inputPricePerMillion) +
    BigInt(usage.output) * BigInt(quote.outputPricePerMillion);
  const micro = (microMillions + 999999n) / 1000000n;
  const amount = micro.toString();
  return isDecimalInteger(amount) ? formatQuoteUsd(formatMicroCreditsPlain(amount), locale) : null;
}

export function useDraftEstimate(
  model: PlaygroundModel,
  {
    draft,
    systemPrompt,
    output,
    messages,
    requests,
  }: {
    draft: string;
    systemPrompt: string;
    output?: number;
    messages: UIMessage[];
    requests?: PendingChat[];
  },
) {
  const locale = useFormattingLocale();
  if (!model.chatRates || model.availability || !output) return null;
  const history = requestMessages(completedHistory(messages, requests).slice(-38));
  const input = estimateInput([...history, { role: 'user', content: draft }], systemPrompt);
  return estimateUsd(model, locale, { input, output });
}

export function ChatMetrics({
  model,
  reply,
  busy,
}: {
  model: PlaygroundModel;
  reply?: UIMessage;
  busy: boolean;
}) {
  const labels = useWorkspaceLabels();
  const t = useTranslations('playground');
  const {
    status,
    estimate: price,
    total: tokens,
    time,
  } = useChatUsage(model, busy ? undefined : reply);
  if (tokens === null && time === null) return null;
  return (
    <div className="mt-3 shrink-0 rounded-xl bg-white/[0.06] px-4 py-2.5 text-[11px] text-white/65 motion-safe:transition-[translate,opacity] motion-safe:duration-200 motion-safe:ease-out motion-safe:starting:translate-y-3 motion-safe:starting:opacity-0">
      <details>
        <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-1 rounded-sm font-mono-tabular focus-visible:outline-2 focus-visible:outline-white [&::-webkit-details-marker]:hidden">
          {tokens !== null && (
            <span className="font-semibold text-white/90">
              {tokens} {labels('tokens')}
            </span>
          )}
          {tokens !== null && time !== null && <span aria-hidden>·</span>}
          {time !== null && <span dir="ltr">{time}s TTFT</span>}
          {price && (
            <>
              <span aria-hidden>·</span>
              <span className="font-semibold text-tertiary-container">
                {labels('est')} <bdi>{price}</bdi>
              </span>
            </>
          )}
          <span className="ms-auto text-secondary-fixed-dim">
            {isCount(status) && <bdi>{status === 200 ? '200 OK' : status}</bdi>}
          </span>
          <Info className="size-3.5" aria-hidden />
        </summary>
        <p className="mt-2 border-t border-white/10 pt-2 leading-4">
          {t('conversationLimit')} {t('contextEstimate')}
        </p>
      </details>
    </div>
  );
}

export function useChatUsage(model: PlaygroundModel, reply: UIMessage | undefined) {
  const locale = useFormattingLocale();
  const meta = reply?.role === 'assistant' && isRecord(reply.metadata) ? reply.metadata : {};
  const { inputTokens, outputTokens, status, ttftMs } = meta;
  const format = new Intl.NumberFormat(locale);
  const capacity = model.contextWindowTokens;
  const time = isCount(ttftMs)
    ? new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(
        ttftMs / 1000,
      )
    : null;
  const base = { status, time, capacity: capacity ? format.format(capacity) : null };
  if (!isCount(inputTokens) || !isCount(outputTokens))
    return {
      ...base,
      percentage: null,
      proportion: null,
      total: null,
      input: '—',
      output: '—',
      estimate: null,
    };
  const total = inputTokens + outputTokens;
  const proportion = capacity && capacity > 0 ? total / capacity : null;
  return {
    percentage:
      proportion === null
        ? null
        : new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 }).format(
            proportion,
          ),
    proportion,
    total: format.format(total),
    ...base,
    input: format.format(inputTokens),
    output: format.format(outputTokens),
    estimate: estimateUsd(model, locale, { input: inputTokens, output: outputTokens }),
  };
}
