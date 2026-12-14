'use client';

import type { ClipboardEvent, KeyboardEvent } from 'react';
import { Input } from '../../../components/ui/input';
import { Textarea } from '../../../components/ui/textarea';
import { Select } from '../../../components/ui/select';
import { cn } from '../../../lib/cn';
import { useFormatter, useTranslations } from '../../../lib/i18n';
import type { useSupportComposer, ComposerOptions } from './use-support-composer';
import { SupportReferencePicker } from './support-reference-picker';

function charCount(value: string) {
  return Array.from(value.trim()).length;
}

export function SupportComposerFields({
  form,
  options,
  onShortcutSubmit,
}: {
  form: ReturnType<typeof useSupportComposer>;
  options: Pick<ComposerOptions, 'ticketId' | 'capabilities' | 'referenceHint'>;
  onShortcutSubmit?: () => void;
}) {
  const { state, locked } = form;
  const { ticketId, capabilities } = options;
  const id = ticketId ? 'support-reply' : 'support-create';
  let savedContent = state.content;
  if (state.intent) {
    const { input } = state.intent;
    savedContent = 'content' in input ? input.content : input.description;
  }
  return (
    <fieldset disabled={locked} className="min-w-0 space-y-5">
      {!ticketId && (
        <CreationFields
          form={form}
          capabilities={capabilities}
          referenceHint={options.referenceHint}
          id={id}
        />
      )}
      <ContentField
        id={id}
        isReply={Boolean(ticketId)}
        value={savedContent}
        error={state.fieldErrors.content}
        minChars={ticketId ? 1 : capabilities.min_description_characters}
        maxChars={capabilities.max_content_characters}
        mimeTypes={capabilities.attachment_mime_types}
        canUpload={form.canUpload}
        onChange={(content) => form.change({ content })}
        onPasteFiles={(files) => void form.uploadMany(files)}
        onShortcutSubmit={onShortcutSubmit}
      />
    </fieldset>
  );
}

function ContentFieldHeader({
  id,
  label,
  count,
  maxChars,
  outOfRange,
}: {
  id: string;
  label: string;
  count: number;
  maxChars: number;
  outOfRange: boolean;
}) {
  const format = useFormatter();
  return (
    <div className="flex items-center justify-between gap-2">
      <div className="inline-flex items-center gap-1">
        <label htmlFor={`${id}-content`} className="text-sm font-medium text-foreground">
          {label}
        </label>
        <span aria-hidden="true" className="text-sm font-medium text-destructive">
          *
        </span>
      </div>
      <span
        className={cn(
          'font-mono-tabular text-xs',
          outOfRange ? 'font-medium text-destructive' : 'text-on-surface-variant',
        )}
      >
        {format.number(count)} / {format.number(maxChars)}
      </span>
    </div>
  );
}

function ContentField({
  id,
  isReply,
  value,
  error,
  minChars,
  maxChars,
  mimeTypes,
  canUpload,
  onChange,
  onPasteFiles,
  onShortcutSubmit,
}: {
  id: string;
  isReply: boolean;
  value: string;
  error?: string;
  minChars: number;
  maxChars: number;
  mimeTypes: readonly string[];
  canUpload: boolean;
  onChange: (value: string) => void;
  onPasteFiles: (files: File[]) => void;
  onShortcutSubmit?: () => void;
}) {
  const t = useTranslations('support');
  const count = charCount(value);
  const outOfRange = count > maxChars || (!isReply && count > 0 && count < minChars);
  const hintKey = isReply ? 'replyHint' : 'descriptionHint';

  function handlePaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    if (!canUpload) return;
    const files = Array.from(event.clipboardData.files).filter((file) =>
      mimeTypes.includes(file.type),
    );
    if (files.length === 0) return;
    event.preventDefault();
    onPasteFiles(files);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (isReply && (event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      onShortcutSubmit?.();
    }
  }

  return (
    <div className="space-y-2">
      <ContentFieldHeader
        id={id}
        label={t(isReply ? 'content' : 'descriptionLabel')}
        count={count}
        maxChars={maxChars}
        outOfRange={outOfRange}
      />
      <Textarea
        id={`${id}-content`}
        rows={isReply ? 3 : 6}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onPaste={handlePaste}
        onKeyDown={handleKeyDown}
        aria-describedby={`${id}-hint`}
        aria-invalid={Boolean(error)}
        className="min-h-24 rounded-xl border-divider bg-surface-low/50 px-4 py-3 text-sm leading-6 aria-invalid:border-destructive"
      />
      <p
        id={`${id}-hint`}
        role={error ? 'alert' : undefined}
        className={
          error ? 'text-xs leading-5 text-destructive' : 'text-xs leading-5 text-on-surface-variant'
        }
      >
        {t(error ?? hintKey)}
      </p>
    </div>
  );
}

function TitleField({
  id,
  value,
  maxChars,
  error,
  onChange,
}: {
  id: string;
  value: string;
  maxChars: number;
  error?: string;
  onChange: (value: string) => void;
}) {
  const t = useTranslations('support');
  const format = useFormatter();
  const count = charCount(value);
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="inline-flex items-center gap-1">
          <label htmlFor={`${id}-title`} className="text-sm font-medium text-foreground">
            {t('subject')}
          </label>
          <span aria-hidden="true" className="text-sm font-medium text-destructive">
            *
          </span>
        </div>
        <span
          className={cn(
            'text-xs tabular-nums',
            count > maxChars ? 'font-medium text-destructive' : 'text-muted-foreground',
          )}
        >
          {format.number(count)} / {format.number(maxChars)}
        </span>
      </div>
      <Input
        id={`${id}-title`}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-describedby={`${id}-title-hint`}
        aria-invalid={Boolean(error)}
        className="h-11 w-full rounded-xl border-divider bg-surface-low/50 px-4 text-sm placeholder:text-outline focus-visible:bg-card focus-visible:ring-2 focus-visible:ring-brand-secondary/30 aria-invalid:border-destructive disabled:cursor-not-allowed disabled:bg-muted/40 disabled:opacity-60"
      />
      <p
        id={`${id}-title-hint`}
        role={error ? 'alert' : undefined}
        className={error ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}
      >
        {t(error ?? 'titleHint')}
      </p>
    </div>
  );
}

function CreationFields({
  form,
  capabilities,
  referenceHint,
  id,
}: {
  form: ReturnType<typeof useSupportComposer>;
  capabilities: ComposerOptions['capabilities'];
  referenceHint?: ComposerOptions['referenceHint'];
  id: string;
}) {
  const t = useTranslations('support');
  const { state, locked } = form;
  const savedCreate =
    state.intent && 'description' in state.intent.input ? state.intent.input : null;
  const activeType = savedCreate?.type ?? state.type;
  return (
    <>
      <div className="grid gap-5 sm:grid-cols-[minmax(10rem,0.4fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-2">
          <span className="block text-sm font-medium text-foreground">
            {t('type')}
            <span aria-hidden="true" className="ms-1 text-destructive">
              *
            </span>
          </span>
          <Select
            label={t('type')}
            value={activeType}
            disabled={locked}
            className="h-11 w-full rounded-xl border-divider bg-surface-low/50"
            options={capabilities.types.map((value) => ({ value, label: t(`types.${value}`) }))}
            onValueChange={(value) => {
              const type = capabilities.types.find((entry) => entry === value);
              if (type) form.change({ type, reference: undefined });
            }}
          />
        </div>
        <TitleField
          id={id}
          value={savedCreate?.title ?? state.title}
          maxChars={capabilities.max_title_characters}
          error={state.fieldErrors.title}
          onChange={(title) => form.change({ title })}
        />
      </div>
      {activeType === 'generation' && (
        <SupportReferencePicker
          value={savedCreate ? savedCreate.reference : state.reference}
          hint={referenceHint}
          onChange={(reference) => form.change({ reference })}
          disabled={locked}
          error={state.fieldErrors.reference}
        />
      )}
    </>
  );
}
