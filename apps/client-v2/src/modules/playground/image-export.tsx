'use client';

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useWorkspaceLabels } from './workspace-labels';
import { useTranslations } from '../../lib/i18n';
import { cn } from '../../lib/cn';

const formats = ['PNG', 'WebP', 'SVG'] as const;
interface Preferences {
  format: (typeof formats)[number];
  alpha: boolean;
}
const initial: Preferences = { format: 'PNG', alpha: true };
export const ImageExportContext = createContext<{
  options: Preferences;
  change: (options: Preferences) => void;
  reset: () => void;
} | null>(null);

export function ImageExportProvider({ children }: { children: ReactNode }) {
  const [options, change] = useState(initial);
  return (
    <ImageExportContext value={{ options, change, reset: () => change(initial) }}>
      {children}
    </ImageExportContext>
  );
}

export function ImageExportFields() {
  const labels = useWorkspaceLabels();
  const settings = useContext(ImageExportContext);
  if (!settings) return null;
  const { options, change } = settings;
  return (
    <>
      <div
        role="group"
        aria-label={labels('outputFormat')}
        title={labels('exportHint')}
        className="grid min-w-0 gap-1.5 text-xs font-semibold text-on-surface-variant max-sm:col-span-full"
      >
        {labels('outputFormat')}
        <span className="sr-only">{labels('exportHint')}</span>
        <div className="grid grid-cols-3 gap-1.5">
          {formats.map((format) => (
            <button
              type="button"
              key={format}
              aria-pressed={options.format === format}
              onClick={() => change({ ...options, format })}
              className="min-h-8 rounded-full bg-surface-container px-1 font-medium hover:text-foreground focus-visible:outline-2 aria-pressed:bg-primary aria-pressed:font-semibold aria-pressed:text-primary-foreground"
            >
              {format}
            </button>
          ))}
        </div>
      </div>
      <button
        type="button"
        role="switch"
        aria-label={labels('transparent')}
        title={labels('exportHint')}
        aria-checked={options.alpha}
        onClick={() => change({ ...options, alpha: !options.alpha })}
        className="col-span-2 flex min-h-12 items-center justify-between gap-3 rounded-2xl bg-surface-low px-4 py-3 text-xs font-semibold focus-visible:outline-2"
      >
        {labels('transparent')}
        <span
          className={cn(
            'rounded-full px-3 py-1',
            options.alpha
              ? 'bg-secondary-container text-[#004b6a] dark:text-on-secondary-container'
              : 'bg-surface-container text-on-surface-variant',
          )}
        >
          {labels(options.alpha ? 'on' : 'off')}
        </span>
      </button>
    </>
  );
}

function encode(canvas: HTMLCanvasElement, format: Preferences['format']) {
  if (format === 'SVG') {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${canvas.width}" height="${canvas.height}"><image width="100%" height="100%" href="${canvas.toDataURL('image/png')}"/></svg>`;
    return new Blob([svg], { type: 'image/svg+xml' });
  }
  const type = `image/${format.toLowerCase()}`;
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob?.type === type ? resolve(blob) : reject(new Error('encode'))),
      type,
      0.95,
    );
  });
}

async function convert(
  url: string,
  options: Preferences,
  { scale, signal }: { scale: 1 | 2; signal: AbortSignal },
) {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error('unavailable');
  const bitmap = await createImageBitmap(await response.blob());
  try {
    signal.throwIfAborted();
    const width = bitmap.width * scale;
    const height = bitmap.height * scale;
    if (width > 8192 || height > 8192 || width * height > 16_777_216) throw new Error('dimensions');
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('canvas');
    if (!options.alpha) {
      context.fillStyle = '#fff';
      context.fillRect(0, 0, width, height);
    }
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, width, height);
    return await encode(canvas, options.format);
  } finally {
    bitmap.close();
  }
}

const action =
  'inline-flex min-h-7 items-center justify-center rounded-full bg-white px-3.5 py-1.5 text-xs font-semibold text-obsidian hover:opacity-85 focus-visible:outline-2 disabled:cursor-not-allowed';

export function ImageDownload({
  url,
  type,
  onDownload,
}: {
  url?: string;
  type?: string;
  onDownload?: () => void;
}) {
  const t = useTranslations('playground');
  const labels = useWorkspaceLabels();
  const options = useContext(ImageExportContext)?.options ?? initial;
  const [failed, setFailed] = useState(false);
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);
  const filename = `oneaster-image.${options.format.toLowerCase()}`;
  async function save(scale: 1 | 2) {
    if (!url) return;
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    setFailed(false);
    try {
      const blob = await convert(url, options, { scale, signal: controller.signal });
      controller.signal.throwIfAborted();
      const link = document.createElement('a');
      link.download = filename;
      link.href = URL.createObjectURL(blob);
      try {
        link.click();
        onDownload?.();
      } finally {
        URL.revokeObjectURL(link.href);
      }
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    }
  }
  return (
    <>
      {url ? (
        <a
          className={action}
          href={url}
          download={filename}
          onClick={(event) => {
            if (options.alpha && type === `image/${options.format.toLowerCase()}`) {
              onDownload?.();
              return;
            }
            event.preventDefault();
            void save(1);
          }}
        >
          {t('download')}
        </a>
      ) : (
        <button type="button" disabled className={action}>
          {t('download')}
        </button>
      )}
      <button
        type="button"
        className={action}
        disabled={!url}
        title={labels('exportHint')}
        onClick={() => void save(2)}
      >
        {labels('upscale')}
      </button>
      {failed && (
        <span role="alert" className="basis-full text-xs text-destructive">
          {t('historyAssetUnavailable')}
        </span>
      )}
    </>
  );
}
