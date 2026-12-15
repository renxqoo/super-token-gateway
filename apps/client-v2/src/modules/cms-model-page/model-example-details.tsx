'use client';

import { useState } from 'react';
import { AudioLines, Clapperboard, Copy, Image as ImageIcon, Text } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '../../components/ui/button';
import { copyText } from '../../lib/copy-text';
import { cn } from '../../lib/cn';
import type { ModelExample, PlaygroundField } from '../model-content';
import { safeContentUrl } from './content-utils';

export function CopyExamplePrompt({
  prompt,
  title,
  compact = false,
}: {
  prompt: string;
  title: string;
  compact?: boolean;
}) {
  const t = useTranslations('cmsModel');
  const actions = useTranslations('modelDetail.playground');
  const [copied, setCopied] = useState<boolean | null>(null);

  async function copy() {
    try {
      setCopied(await copyText(prompt));
    } catch {
      setCopied(false);
    }
  }
  return (
    <div className={compact ? 'inline-flex items-center gap-2' : 'mt-1.5'}>
      <Button
        variant="outline"
        className={
          compact
            ? 'h-8 rounded-full border-0 bg-surface-low px-3.5 text-xs font-semibold text-on-surface-variant hover:bg-surface-container hover:text-foreground'
            : 'w-full px-2.5'
        }
        aria-label={`${actions('copy')} · ${t('samplePrompt')} · ${title}`}
        onClick={() => void copy()}
      >
        <Copy aria-hidden="true" className="size-3.5" />
        {compact ? actions('copy') : `${actions('copy')} · ${t('samplePrompt')}`}
      </Button>
      {copied !== null && (
        <p role="status" className="text-xs text-muted-foreground">
          {t(copied ? 'copied' : 'copyFailed')}
        </p>
      )}
    </div>
  );
}

export function ExampleDescription({
  example,
  fields,
  expanded = false,
  showTitle = true,
  className,
}: {
  example: ModelExample;
  fields: PlaygroundField[];
  expanded?: boolean;
  showTitle?: boolean;
  className?: string;
}) {
  const t = useTranslations('cmsModel');
  const prompt = example.prompt.trim();
  const settings = Object.keys(example.settings).length > 0;
  if (!showTitle && !example.description && !prompt && !settings) return null;
  return (
    <div className={cn('min-w-0 space-y-3', className)}>
      {showTitle && (
        <h3 className="text-base leading-snug font-semibold wrap-anywhere">{example.title}</h3>
      )}
      {example.description && (
        <p className="text-sm leading-6 text-muted-foreground wrap-anywhere">
          {example.description}
        </p>
      )}
      {prompt && (
        <details open={expanded} className="rounded-2xl bg-surface-low p-4 text-sm">
          <summary className="cursor-pointer text-xs font-semibold tracking-wider text-on-surface-variant uppercase focus-visible:outline-2 focus-visible:outline-ring">
            {t('samplePrompt')}
          </summary>
          <p className="mt-2.5 whitespace-pre-wrap wrap-anywhere text-foreground">
            {example.prompt}
          </p>
        </details>
      )}
      {settings && <ExampleSettings example={example} fields={fields} />}
    </div>
  );
}

function ExampleSettings({
  example,
  fields,
}: {
  example: ModelExample;
  fields: PlaygroundField[];
}) {
  const t = useTranslations('cmsModel');
  return (
    <div>
      <h4 className="text-xs font-medium text-muted-foreground">{t('sampleSettings')}</h4>
      <dl className="mt-2.5 grid gap-3 rounded-2xl bg-surface-low p-4 text-sm sm:grid-cols-2">
        {Object.entries(example.settings).map(([key, value]) => {
          const field = fields.find((item) => item.name === key);
          const label = field?.options?.find((option) => option.value === value)?.label;
          let display;
          if (typeof value === 'boolean') display = t(value ? 'booleanTrue' : 'booleanFalse');
          else if (label !== undefined) display = label;
          else if (value === '') display = t('emptyValue');
          else display = typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value);
          return (
            <div key={key} className="min-w-0">
              <dt className="text-xs text-muted-foreground">{field?.label ?? key}</dt>
              <dd className="mt-1 whitespace-pre-wrap wrap-anywhere">
                {typeof value === 'object' ? (
                  <code dir="ltr" translate="no" className="block font-code text-xs">
                    {display}
                  </code>
                ) : (
                  <bdi>{display}</bdi>
                )}
                {label && label !== value && (
                  <code className="ms-2 text-xs text-muted-foreground" dir="ltr" translate="no">
                    {typeof value === 'object' ? JSON.stringify(value) : String(value)}
                  </code>
                )}
              </dd>
            </div>
          );
        })}
      </dl>
    </div>
  );
}

const coverIcon = {
  image: ImageIcon,
  video: Clapperboard,
  audio: AudioLines,
  text: Text,
  none: Text,
};

function coverAspectClass(featured: boolean, isVideo: boolean) {
  if (featured) return 'aspect-video lg:h-full lg:min-h-[280px]';
  return isVideo ? 'aspect-video' : 'aspect-[16/10]';
}

export function ExampleCover({
  example,
  isVideo,
  featured = false,
}: {
  example: ModelExample;
  isVideo: boolean;
  featured?: boolean;
}) {
  const source = safeContentUrl(
    example.mediaType === 'image' ? example.mediaUrl : example.posterUrl,
  );
  const Icon = coverIcon[example.mediaType];
  let preview;
  if (source) {
    preview = (
      <img
        src={source}
        alt=""
        loading="lazy"
        className="size-full object-cover motion-safe:transition-transform motion-safe:duration-500 motion-safe:group-hover:scale-[1.03]"
      />
    );
  } else if (example.mediaType === 'text' && example.outputText) {
    preview = (
      <span className="line-clamp-3 self-start p-3 text-start font-code text-xs leading-5 whitespace-pre-wrap wrap-anywhere text-muted-foreground sm:p-4">
        {example.outputText}
      </span>
    );
  } else {
    preview = <Icon className="size-6 text-muted-foreground" />;
  }
  return (
    <span
      aria-hidden="true"
      className={cn(
        'relative grid w-full place-items-center overflow-hidden bg-surface-low',
        coverAspectClass(featured, isVideo),
      )}
    >
      {preview}
      {source && (example.mediaType === 'video' || example.mediaType === 'audio') && (
        <span className="font-mono-tabular absolute end-3 top-3 inline-flex items-center gap-1.5 rounded-full bg-obsidian/75 px-2.5 py-1 text-[11px] font-medium text-white backdrop-blur-md">
          <Icon className="size-3.5" />
          <span>{example.mediaType === 'video' ? 'Video' : 'Audio'}</span>
        </span>
      )}
    </span>
  );
}
