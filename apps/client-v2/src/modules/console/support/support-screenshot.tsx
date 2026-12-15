'use client';

import { useEffect, useRef, useState } from 'react';
import { DownloadIcon, ExpandIcon, ImageIcon, XIcon } from 'lucide-react';
import {
  Attachment,
  AttachmentAction,
  AttachmentActions,
  AttachmentContent,
  AttachmentDescription,
  AttachmentMedia,
  AttachmentTitle,
  AttachmentTrigger,
} from '../../../components/ui/attachment';
import { Button } from '../../../components/ui/button';
import { Dialog } from '../../../components/ui/dialog';
import { MediaLightbox } from '../../../components/ui/media-lightbox';
import { Spinner } from '../../../components/ui/spinner';
import { cn } from '../../../lib/cn';
import { useFormatter, useLocale, useTranslations } from '../../../lib/i18n';
import { useAccountQueryScope } from '../../../lib/query';
import { useConsoleAccount } from '../account';
import type { AuthError } from '../../auth';
import type { SupportAttachment } from './support-contract';
import { readScreenshot } from './support-attachment-client';
import { SupportError } from './support-error';
import { formatSupportBytes } from './support-ui';

interface ScreenshotProps {
  attachment: SupportAttachment;
  name?: string;
  disabled?: boolean;
  onRemove?: () => void;
  onReject?: (error: AuthError) => void;
}
export function SupportScreenshot(props: ScreenshotProps) {
  const { epoch, revision, owner } = useAccountQueryScope();
  return (
    <SupportScreenshotContent
      key={`${owner?.issuer}:${owner?.id}:${revision}:${epoch}:${props.attachment.id}`}
      {...props}
    />
  );
}
function useScreenshotLoader(attachmentId: string, onReject?: (error: AuthError) => void) {
  const owner = useConsoleAccount();
  const scope = useAccountQueryScope();
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<AuthError | null>(null);
  const [pending, setPending] = useState(false);
  const request = useRef<AbortController | null>(null);
  const objectUrl = useRef<string | null>(null);
  useEffect(
    () => () => {
      request.current?.abort();
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
    },
    [],
  );
  async function show() {
    if (request.current || !scope.capture()()) return;
    const current = scope.capture();
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setError(null);
    const result = await readScreenshot(owner, attachmentId, controller.signal);
    if (controller.signal.aborted || !current()) return;
    request.current = null;
    setPending(false);
    if (!result.ok) {
      setError(result.error);
      if (result.error.kind === 'unauthenticated' || result.error.kind === 'session-changed')
        onReject?.(result.error);
      return;
    }
    if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
    objectUrl.current = URL.createObjectURL(result.data);
    setUrl(objectUrl.current);
  }
  function hide() {
    request.current?.abort();
    request.current = null;
    if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
    objectUrl.current = null;
    setUrl(null);
    setPending(false);
  }
  return { url, error, pending, show, hide };
}
function SupportScreenshotContent({
  attachment,
  name,
  disabled,
  onRemove,
  onReject,
}: ScreenshotProps) {
  const format = useFormatter();
  const loader = useScreenshotLoader(attachment.id, onReject);
  const sizeLabel = formatSupportBytes(attachment.size_bytes, format);
  if (name)
    return (
      <UploadedScreenshotCard
        attachmentId={attachment.id}
        name={name}
        sizeLabel={sizeLabel}
        disabled={disabled}
        onRemove={onRemove}
        loader={loader}
      />
    );
  return (
    <MessageScreenshotCard attachmentId={attachment.id} sizeLabel={sizeLabel} loader={loader} />
  );
}
function UploadedScreenshotCard({
  attachmentId,
  name,
  sizeLabel,
  disabled,
  onRemove,
  loader,
}: {
  attachmentId: string;
  name: string;
  sizeLabel: string;
  disabled?: boolean;
  onRemove?: () => void;
  loader: ReturnType<typeof useScreenshotLoader>;
}) {
  const t = useTranslations('support');
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Attachment className="w-full sm:w-72">
        <AttachmentMedia>
          <ImageIcon aria-hidden="true" />
        </AttachmentMedia>
        <AttachmentContent>
          <AttachmentTitle title={name}>{name}</AttachmentTitle>
          <AttachmentDescription>{sizeLabel}</AttachmentDescription>
        </AttachmentContent>
        {onRemove && (
          <AttachmentActions>
            <AttachmentAction
              aria-label={`${t('remove')}: ${name}`}
              disabled={disabled}
              onClick={onRemove}
            >
              <XIcon aria-hidden="true" />
            </AttachmentAction>
          </AttachmentActions>
        )}
        <AttachmentTrigger
          ref={trigger}
          aria-label={`${t('view')}: ${name}`}
          disabled={disabled}
          onClick={() => {
            setOpen(true);
            void loader.show();
          }}
        />
      </Attachment>
      <Dialog
        title={t('screenshots')}
        closeLabel={t('hide')}
        open={open}
        finalFocus={trigger}
        onOpenChange={(next) => {
          if (!next) {
            setOpen(false);
            loader.hide();
          }
        }}
      >
        <p className="mb-4 text-sm text-muted-foreground wrap-anywhere">{name}</p>
        {loader.pending && (
          <div className="flex justify-center py-8">
            <Spinner aria-label={t('screenshots')} />
          </div>
        )}
        {loader.url && (
          <div className="space-y-3">
            <img
              src={loader.url}
              alt={t('screenshots')}
              className="mx-auto max-h-[60dvh] max-w-full rounded-lg border border-border object-contain"
            />
            <div className="flex justify-end">
              <a
                href={loader.url}
                download={`${attachmentId}.png`}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-control border border-border px-3 text-xs font-medium text-foreground hover:bg-secondary"
              >
                <DownloadIcon aria-hidden="true" className="size-3.5" />
                {sizeLabel}
              </a>
            </div>
          </div>
        )}
        {loader.error && <SupportError error={loader.error} />}
      </Dialog>
    </>
  );
}
function MessageScreenshotCard({
  attachmentId,
  sizeLabel,
  loader,
}: {
  attachmentId: string;
  sizeLabel: string;
  loader: ReturnType<typeof useScreenshotLoader>;
}) {
  const t = useTranslations('support');
  const locale = useLocale();
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const zoomTrigger = useRef<HTMLButtonElement>(null);
  function closePreview() {
    setLightboxOpen(false);
    loader.hide();
  }
  return (
    <div
      className={cn(
        'flex w-fit min-w-0 max-w-full flex-col gap-2',
        loader.url && 'rounded-xl border border-border bg-surface-subtle/40 p-2.5',
      )}
    >
      <div className="flex w-full items-center justify-between gap-2">
        <Button
          variant="outline"
          aria-label={t(loader.url ? 'hide' : 'view')}
          aria-busy={loader.pending}
          aria-disabled={loader.pending || undefined}
          aria-expanded={Boolean(loader.url)}
          onClick={loader.url ? closePreview : () => void loader.show()}
          className="h-auto min-h-11 gap-2.5 rounded-xl border-0 bg-card px-3 py-2 text-start shadow-[0_4px_16px_rgba(15,23,42,0.04)] hover:bg-surface-low dark:shadow-none dark:ring-1 dark:ring-border"
        >
          <span
            aria-hidden="true"
            className="grid size-7 shrink-0 place-items-center rounded-lg bg-surface-low text-brand-secondary"
          >
            {loader.pending ? (
              <Spinner className="size-3.5" aria-hidden="true" />
            ) : (
              <ImageIcon className="size-4" />
            )}
          </span>
          <span className="flex flex-col items-start">
            <span className="text-xs leading-tight font-semibold text-foreground">
              {t(loader.url ? 'hide' : 'view')}
            </span>
            <span
              aria-hidden="true"
              className="font-mono-tabular mt-0.5 inline-flex items-center gap-1 text-[10px] leading-tight text-on-surface-variant"
            >
              <span>{sizeLabel}</span>
              <span>· PNG</span>
            </span>
          </span>
        </Button>
        {loader.url && (
          <a
            href={loader.url}
            download={`${attachmentId}.png`}
            aria-label={`${attachmentId}.png`}
            className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-background text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <DownloadIcon aria-hidden="true" className="size-3.5" />
          </a>
        )}
      </div>
      {loader.url && (
        <>
          <button
            ref={zoomTrigger}
            type="button"
            onClick={() => setLightboxOpen(true)}
            aria-label={t('view')}
            className="group relative block w-fit max-w-full self-start overflow-hidden rounded-lg border border-border/60 bg-background focus-visible:outline-2 focus-visible:outline-ring"
          >
            <img
              src={loader.url}
              alt={t('screenshots')}
              className="block h-auto max-h-72 max-w-full object-contain transition-transform duration-200 group-hover:scale-[1.01]"
            />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute end-2 bottom-2 inline-flex size-7 items-center justify-center rounded-full bg-black/65 text-white opacity-80 transition-opacity group-hover:opacity-100"
            >
              <ExpandIcon className="size-3.5" />
            </span>
          </button>
          <MediaLightbox
            items={[{ id: attachmentId, kind: 'image', src: loader.url, alt: t('screenshots') }]}
            index={0}
            open={lightboxOpen}
            onOpenChange={setLightboxOpen}
            locale={locale}
            finalFocus={zoomTrigger}
            labels={{
              title: t('screenshots'),
              close: t('hide'),
              loading: t('screenshots'),
              error: t('errors.attachment'),
            }}
          />
        </>
      )}
      {loader.error && <SupportError error={loader.error} />}
    </div>
  );
}
