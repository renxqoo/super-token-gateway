'use client';

import { useRef, useState } from 'react';
import { ArrowRight, ArrowUpRight } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Card } from '../../components/ui/card';
import { Dialog } from '../../components/ui/dialog';
import { cn } from '../../lib/cn';
import type { ModelExample, PlaygroundField } from '../model-content';
import { ExampleMedia } from './example-media';
import { CopyExamplePrompt, ExampleCover, ExampleDescription } from './model-example-details';

type DetailKind = 'text' | 'image' | 'video' | 'audio' | 'embedding';

export function ModelExamples({
  examples,
  fields,
  presentation = 'card',
  kind,
  hasTrial = false,
}: {
  examples: ModelExample[];
  fields: PlaygroundField[];
  presentation?: 'card' | 'detail';
  kind?: DetailKind;
  hasTrial?: boolean;
}) {
  const t = useTranslations('cmsModel');
  if (examples.length === 0) return null;
  if (presentation === 'detail') {
    if (kind === 'text' || kind === 'embedding' || kind === 'audio') {
      return (
        <InteractiveUseCases hasTrial={hasTrial} examples={examples} fields={fields} kind={kind} />
      );
    }
    return <ExampleGallery examples={examples} fields={fields} kind={kind} />;
  }
  return (
    <section id="model-examples" aria-labelledby="model-examples-title" className="scroll-mt-24">
      <h2 id="model-examples-title" className="text-2xl font-medium tracking-tight">
        {t('examples')}
      </h2>
      <div className={`mt-5 grid gap-5 ${examples.length > 1 ? 'md:grid-cols-2' : ''}`}>
        {examples.map((example) => (
          <Card key={example.key} className="flex flex-col gap-4 p-5">
            <ExampleMedia example={example} />
            <ExampleDescription example={example} fields={fields} expanded />
          </Card>
        ))}
      </div>
    </section>
  );
}

function InteractiveUseCases({
  hasTrial,
  examples,
  fields,
  kind,
}: {
  examples: ModelExample[];
  fields: PlaygroundField[];
  kind: 'text' | 'embedding' | 'audio';
  hasTrial?: boolean;
}) {
  const t = useTranslations('cmsModel');
  const catalog = useTranslations('catalog');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? examples : examples.slice(0, 4);
  const active = visible[selectedIndex] ?? visible[0];
  const isAudio = kind === 'audio';
  const accentBorder = isAudio ? 'border-brand-secondary' : 'border-tertiary-container';
  const accentNumber = isAudio ? 'text-brand-secondary' : 'text-tertiary';

  return (
    <div id="model-examples" className="min-w-0">
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="font-mono-tabular mb-2 text-xs font-semibold tracking-wider text-brand-secondary uppercase">
            {isAudio ? 'Audio Use Cases' : 'Use Cases'}
          </p>
          <h2 className="font-heading text-3xl font-extrabold tracking-tight text-foreground">
            {t('examples')}
          </h2>
        </div>
        {hasTrial && (
          <a href="#studio" className="text-xs font-semibold text-brand-secondary hover:underline">
            {isAudio ? 'Try with your own script →' : 'Try with your own prompt →'}
          </a>
        )}
      </div>
      <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-12">
        <div className="space-y-3 lg:col-span-4">
          {visible.map((example, idx) => {
            const isSelected = idx === selectedIndex;
            const num = String(idx + 1).padStart(2, '0');
            return (
              <button
                key={example.key}
                type="button"
                aria-pressed={isSelected}
                onClick={() => setSelectedIndex(idx)}
                className={cn(
                  'w-full rounded-2xl p-5 text-start transition-all',
                  isSelected
                    ? `border-s-4 ${accentBorder} bg-card ambient-shadow`
                    : 'bg-surface-low/80 hover:bg-card',
                )}
              >
                <div
                  className={cn(
                    'font-mono-tabular mb-1 text-xs font-bold',
                    isSelected ? accentNumber : 'text-on-surface-variant',
                  )}
                >
                  {num}
                </div>
                <div className="text-sm font-bold text-foreground">{example.title}</div>
                {example.description && (
                  <p className="mt-1 line-clamp-2 text-xs text-on-surface-variant">
                    {example.description}
                  </p>
                )}
              </button>
            );
          })}
          {!expanded && examples.length > 4 && (
            <button
              type="button"
              onClick={() => setExpanded(true)}
              className="inline-flex min-h-10 cursor-pointer items-center rounded-full bg-surface-low px-5 text-xs font-semibold text-foreground hover:bg-surface-container focus-visible:outline-2 focus-visible:outline-ring"
            >
              {catalog('loadMore')}
            </button>
          )}
        </div>
        <div className="space-y-5 rounded-3xl bg-card p-6 ambient-shadow sm:p-7 lg:col-span-8">
          <div>
            <h3 className="font-heading text-xl font-bold text-foreground">{active.title}</h3>
          </div>
          <ExampleDescription example={active} fields={fields} expanded showTitle={false} />
          <ExampleMedia example={active} presentation="detail" />
          <div className="flex flex-wrap items-center gap-3 pt-1">
            {hasTrial && (
              <a
                href="#studio"
                className="inline-flex items-center gap-1.5 rounded-full bg-primary px-5 py-2.5 text-xs font-semibold text-primary-foreground transition-opacity hover:opacity-90"
              >
                <span>Use in Playground</span>
                <ArrowRight className="size-3.5 rtl:rotate-180" aria-hidden="true" />
              </a>
            )}
            {active.prompt.trim() && (
              <CopyExamplePrompt prompt={active.prompt} title={active.title} compact />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function ExampleGallery({
  examples,
  fields,
  kind,
}: {
  examples: ModelExample[];
  fields: PlaygroundField[];
  kind?: DetailKind;
}) {
  const t = useTranslations('cmsModel');
  const catalog = useTranslations('catalog');
  const demo = useTranslations('demo');
  const isVideo = kind === 'video';
  return (
    <div id="model-examples" className="min-w-0">
      <div className="mb-8">
        <p className="font-mono-tabular mb-2 text-xs font-semibold tracking-wider text-brand-secondary uppercase">
          {isVideo ? 'Workflows' : 'Examples'}
        </p>
        <h2 className="font-heading text-3xl font-extrabold tracking-tight text-foreground">
          {t('examples')}
        </h2>
      </div>
      <ExampleGrid examples={examples.slice(0, 3)} fields={fields} isVideo={isVideo} />
      {examples.length > 3 && (
        <details className="group mt-6">
          <summary className="inline-flex min-h-10 cursor-pointer list-none items-center rounded-full bg-surface-low px-5 text-xs font-semibold text-foreground hover:bg-surface-container focus-visible:outline-2 focus-visible:outline-ring">
            <span className="group-open:hidden">{catalog('loadMore')}</span>
            <span className="hidden group-open:inline">{demo('titles.close')}</span>
          </summary>
          <ExampleGrid examples={examples.slice(3)} fields={fields} isVideo={isVideo} />
        </details>
      )}
    </div>
  );
}

function exampleGridColumns(count: number) {
  if (count === 1) return 'grid-cols-1';
  if (count === 2) return 'md:grid-cols-2';
  return 'md:grid-cols-3';
}

function ExampleGrid({
  examples,
  fields,
  isVideo,
}: {
  examples: ModelExample[];
  fields: PlaygroundField[];
  isVideo: boolean;
}) {
  const featured = examples.length === 1;
  return (
    <div data-example-grid className={cn('grid gap-6', exampleGridColumns(examples.length))}>
      {examples.map((example, idx) => (
        <ExampleCard
          key={example.key}
          example={example}
          fields={fields}
          index={idx}
          isVideo={isVideo}
          featured={featured}
        />
      ))}
    </div>
  );
}

function ExampleCardSummaryBody({
  example,
  num,
  featured,
}: {
  example: ModelExample;
  num: string;
  featured: boolean;
}) {
  return (
    <div
      className={cn('p-6 pb-3', featured && 'flex flex-col justify-between lg:col-span-6 lg:p-8')}
    >
      <div>
        <h3 className="flex items-start justify-between gap-2 font-heading text-base leading-snug font-bold wrap-anywhere text-foreground">
          <span>
            <span className="font-mono-tabular me-1.5 text-xs font-semibold text-outline">
              {num} ·
            </span>
            {example.title}
          </span>
          <ArrowUpRight
            aria-hidden="true"
            className="mt-0.5 size-4 shrink-0 text-outline transition-colors group-hover:text-brand-secondary rtl:-scale-x-100"
          />
        </h3>
        {example.description && (
          <p
            className={cn(
              'mt-2 text-sm leading-relaxed text-on-surface-variant',
              featured ? 'line-clamp-5' : 'line-clamp-3',
            )}
          >
            {example.description}
          </p>
        )}
        {featured && example.prompt.trim() && (
          <p className="mt-4 line-clamp-3 rounded-2xl bg-surface-low px-4 py-3 font-mono-tabular text-xs leading-relaxed text-on-surface-variant">
            {example.prompt}
          </p>
        )}
      </div>
      {featured && (
        <div className="mt-6 flex flex-wrap items-center gap-2.5">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground">
            <span>Inspect example</span>
            <ArrowRight className="size-3.5 rtl:rotate-180" aria-hidden="true" />
          </span>
        </div>
      )}
    </div>
  );
}

function ExampleCard({
  example,
  fields,
  index = 0,
  isVideo = false,
  featured = false,
}: {
  example: ModelExample;
  fields: PlaygroundField[];
  index?: number;
  isVideo?: boolean;
  featured?: boolean;
}) {
  const demo = useTranslations('demo');
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLElement>(null);
  const hasPrompt = Boolean(example.prompt.trim());
  const num = String(index + 1).padStart(2, '0');
  return (
    <article
      className={cn(
        'flex min-w-0 flex-col justify-between overflow-hidden rounded-3xl bg-card ambient-shadow transition-all duration-200 hover:-translate-y-0.5 hover:shadow-card',
        featured && 'lg:grid lg:grid-cols-12 lg:items-stretch',
      )}
    >
      <details className={cn(featured && 'lg:contents')}>
        <summary
          ref={trigger}
          className={cn(
            'group block cursor-pointer list-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden',
            featured && 'lg:contents',
          )}
          onClick={(event) => {
            event.preventDefault();
            setOpen(true);
          }}
        >
          <div className={cn(featured && 'lg:col-span-6 lg:h-full')}>
            <ExampleCover example={example} isVideo={isVideo} featured={featured} />
          </div>
          <ExampleCardSummaryBody example={example} num={num} featured={featured} />
        </summary>
        <div className="space-y-3 px-6 pb-4">
          <ExampleMedia example={example} />
          <ExampleDescription example={example} fields={fields} expanded showTitle={false} />
        </div>
      </details>
      {!featured && (
        <div className="mt-auto flex flex-wrap items-center gap-2 px-6 pt-3 pb-6">
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-full bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground transition-opacity hover:opacity-90"
          >
            <span>Inspect example</span>
            <ArrowRight className="size-3.5 rtl:rotate-180" aria-hidden="true" />
          </button>
          {hasPrompt && <CopyExamplePrompt prompt={example.prompt} title={example.title} compact />}
        </div>
      )}
      <Dialog
        title={example.title}
        closeLabel={demo('titles.close')}
        open={open}
        onOpenChange={setOpen}
        finalFocus={trigger}
      >
        <ExampleMedia
          example={example}
          presentation={example.mediaType === 'image' ? 'card' : 'detail'}
        />
        <ExampleDescription
          example={example}
          fields={fields}
          expanded
          showTitle={false}
          className="mt-4"
        />
        {hasPrompt && <CopyExamplePrompt prompt={example.prompt} title={example.title} />}
      </Dialog>
    </article>
  );
}
