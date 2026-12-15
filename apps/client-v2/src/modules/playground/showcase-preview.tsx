'use client';
import { useTranslations } from '../../lib/i18n';
import type { PlaygroundExample, MediaKind, VisualCapabilities } from './contract';
import { MediaAsset } from './media-asset';
import { ShowcaseFeedback } from './showcase-feedback';
import { ShowcaseAction } from './showcase-action';
import { CreationSettings } from './creation-task';
export function ShowcasePreview({
  example,
  kind,
  modelName,
  capabilities,
  onRefresh,
  preparing,
  error,
  onApply,
}: {
  example: PlaygroundExample;
  capabilities?: VisualCapabilities;
  onRefresh: () => void;
  kind: MediaKind;
  modelName: string;
  preparing?: string;
  error?: string;
  onApply: () => void;
}) {
  const t = useTranslations('playground');
  return (
    <div className="grid min-w-0 gap-5 md:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
      <div className="min-w-0 md:sticky md:top-0 md:self-start">
        {example.url && (
          <MediaAsset
            key={example.key}
            kind={kind}
            url={example.url}
            alt={example.alt ?? example.title}
            poster={example.poster}
          />
        )}
      </div>
      <div className="flex min-w-0 flex-col gap-5">
        <p className="text-[13px] text-on-surface-variant">{modelName}</p>
        {example.description && (
          <p className="text-sm text-muted-foreground">{example.description}</p>
        )}
        <p className="max-h-60 overflow-y-auto whitespace-pre-wrap text-sm wrap-anywhere">
          {example.prompt}
        </p>
        <CreationSettings fields={example.settings} />
        {example.provenance && (
          <p className="text-xs text-muted-foreground">
            {example.provenance.sourceUrl ? (
              <a
                href={example.provenance.sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="underline"
              >
                {example.provenance.sourceLabel}
              </a>
            ) : (
              example.provenance.sourceLabel
            )}
          </p>
        )}
        {example.showcase?.reuseNotice && (
          <p className="text-xs text-muted-foreground">{example.showcase.reuseNotice}</p>
        )}
        <p className="text-xs text-muted-foreground">{t('referenceHelp')}</p>
        <ShowcaseAction
          example={example}
          capabilities={capabilities}
          preparing={preparing}
          onApply={onApply}
          onRefresh={onRefresh}
          prominent
        />
        <ShowcaseFeedback error={error} onRefresh={onRefresh} />
      </div>
    </div>
  );
}
