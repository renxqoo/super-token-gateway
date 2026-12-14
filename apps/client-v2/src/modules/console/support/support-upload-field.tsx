'use client';

import { useRef, useState } from 'react';
import { PaperclipIcon } from 'lucide-react';
import {
  Attachment,
  AttachmentContent,
  AttachmentDescription,
  AttachmentMedia,
  AttachmentTitle,
} from '../../../components/ui/attachment';
import { Spinner } from '../../../components/ui/spinner';
import { cn } from '../../../lib/cn';
import { useFormatter, useTranslations } from '../../../lib/i18n';
import type { ComposerOptions, useSupportComposer } from './use-support-composer';
import { SupportError, SupportFieldError } from './support-error';
import { SupportScreenshot } from './support-screenshot';
import { formatSupportBytes } from './support-ui';

function isFieldUploadError(error: ReturnType<typeof useSupportComposer>['state']['uploadError']) {
  if (!error) return false;
  return error.kind === 'validation' || error.httpStatus === 413 || error.httpStatus === 415;
}

function UploadFeedback({
  error,
  fieldError,
  id,
}: {
  error: ReturnType<typeof useSupportComposer>['state']['uploadError'];
  fieldError: boolean;
  id: string;
}) {
  if (!error) return null;
  if (fieldError) return <SupportFieldError error={error} id={`${id}-files-error`} />;
  return <SupportError error={error} />;
}

function UploadDropzone({
  id,
  disabled,
  invalid,
  describedBy,
  dragging,
  notice,
  onPick,
  onDraggingChange,
  onDropFiles,
}: {
  id: string;
  disabled: boolean;
  invalid: boolean;
  describedBy: string;
  dragging: boolean;
  notice: string;
  onPick: () => void;
  onDraggingChange: (dragging: boolean) => void;
  onDropFiles: (files: File[]) => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-invalid={invalid}
      aria-describedby={describedBy}
      onClick={onPick}
      onDragOver={(event) => {
        if (disabled) return;
        event.preventDefault();
        onDraggingChange(true);
      }}
      onDragLeave={() => onDraggingChange(false)}
      onDrop={(event) => {
        event.preventDefault();
        onDraggingChange(false);
        if (disabled) return;
        const files = Array.from(event.dataTransfer.files);
        if (files.length > 0) onDropFiles(files);
      }}
      className={cn(
        'group flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-xl border border-dashed border-border bg-surface-low/40 px-3 py-2 text-start transition-colors hover:border-foreground/40 hover:bg-surface-low focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-60 aria-invalid:border-destructive',
        dragging && 'border-brand-secondary bg-secondary-container/20',
      )}
    >
      <PaperclipIcon aria-hidden="true" className="size-4 shrink-0 text-on-surface-variant" />
      <span
        id={`${id}-files-hint`}
        className="min-w-0 flex-1 text-xs leading-5 text-on-surface-variant transition-colors group-hover:text-foreground"
      >
        {notice}
      </span>
    </button>
  );
}

function UploadedAttachmentList({
  form,
  label,
}: {
  form: ReturnType<typeof useSupportComposer>;
  label: string;
}) {
  const format = useFormatter();
  const { state, locked, attachmentBusy } = form;
  if (state.uploads.length === 0 && !state.uploading) return null;
  return (
    <ul className="flex min-w-0 flex-wrap gap-3" aria-label={label}>
      {state.uploads.map((item) => (
        <li key={item.id} className="min-w-0 max-w-full">
          <SupportScreenshot
            attachment={item}
            name={item.name}
            disabled={locked || attachmentBusy}
            onRemove={() => void form.remove(item.id)}
            onReject={form.reject}
          />
        </li>
      ))}
      {state.uploading && (
        <li className="min-w-0 max-w-full">
          <Attachment state="uploading" className="w-full sm:w-64" aria-busy="true">
            <AttachmentMedia>
              <Spinner aria-label={label} />
            </AttachmentMedia>
            <AttachmentContent>
              <AttachmentTitle>{state.uploading.name}</AttachmentTitle>
              <AttachmentDescription>
                {formatSupportBytes(state.uploading.size, format)}
              </AttachmentDescription>
            </AttachmentContent>
          </Attachment>
        </li>
      )}
    </ul>
  );
}

export function SupportUploadField({
  form,
  capabilities,
  id,
}: {
  form: ReturnType<typeof useSupportComposer>;
  capabilities: ComposerOptions['capabilities'];
  id: string;
}) {
  const t = useTranslations('support');
  const format = useFormatter();
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const { state, canUpload } = form;
  const fieldError = isFieldUploadError(state.uploadError);
  const uploadDisabled = !canUpload;
  const describedBy = `${id}-files-hint${fieldError ? ` ${id}-files-error` : ''}`;
  const invalid = Boolean(state.uploadError);
  return (
    <div className="min-w-0 max-w-full grow basis-72 space-y-2 sm:max-w-md">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={`${id}-files`} className="text-sm font-medium text-foreground">
          {t('screenshots')}
        </label>
        <span className="font-mono-tabular text-xs text-on-surface-variant">
          {format.number(state.uploads.length)} / {format.number(capabilities.max_attachments)}
        </span>
      </div>
      <UploadedAttachmentList form={form} label={t('screenshots')} />
      <input
        ref={input}
        id={`${id}-files`}
        type="file"
        multiple
        accept={capabilities.attachment_mime_types.join(',')}
        disabled={uploadDisabled}
        className="sr-only"
        tabIndex={-1}
        aria-invalid={invalid}
        aria-describedby={describedBy}
        onChange={(event) => {
          const files = event.target.files ? Array.from(event.target.files) : [];
          event.target.value = '';
          if (files.length > 0) void form.uploadMany(files);
        }}
      />
      <UploadDropzone
        id={id}
        disabled={uploadDisabled}
        invalid={invalid}
        describedBy={describedBy}
        dragging={dragging}
        notice={t('attachmentNotice')}
        onPick={() => input.current?.click()}
        onDraggingChange={setDragging}
        onDropFiles={(files) => void form.uploadMany(files)}
      />
      <UploadFeedback error={state.uploadError} fieldError={fieldError} id={id} />
    </div>
  );
}
