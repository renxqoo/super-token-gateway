'use client';

import { useEffect, useEffectEvent, useRef, useState, type RefObject, type ReactNode } from 'react';
import { useRouter, usePathname } from '../../lib/navigation';
import { ShowcaseAction } from './showcase-action';
import { useSearchParams } from 'next/navigation';
import { supportsShowcaseRecipe } from './showcase-eligibility';
import { MediaDialog } from './creation-style';
import { useTranslations } from '../../lib/i18n';
import type { MediaKind, PlaygroundExample, PlaygroundModel, VisualCapabilities } from './contract';
import { ShowcaseFeedback } from './showcase-feedback';
import { ShowcasePreview } from './showcase-preview';
import { artworkEvent, emitCreationEvent } from './creation-source';
import { ShowcaseCardMedia } from './showcase-card-media';

export function CreationTemplates({
  active: galleryActive = true,
  restoring,
  examples,
  model,
  modelName,
  capabilities,
  kind,
  onApply,
  cancelApply,
  prompt,
  preparing,
  error,
}: {
  active?: boolean;
  restoring?: boolean;
  model: PlaygroundModel;
  capabilities?: VisualCapabilities;
  examples: readonly PlaygroundExample[];
  modelName: string;
  kind: MediaKind;
  onApply: (example: PlaygroundExample) => Promise<boolean>;
  cancelApply: () => void;
  preparing?: string;
  error?: string;
  prompt: RefObject<HTMLTextAreaElement | null>;
}) {
  const router = useRouter();
  function refresh() {
    close();
    router.refresh();
  }
  const t = useTranslations('playground');
  const { linked, remix } = useLinkedExample(examples, capabilities);
  const [selected, setSelected] = useState<PlaygroundExample | undefined>(() =>
    remix ? undefined : linked,
  );
  const [active, setActive] = useState<string>();
  const { rememberTrigger, startPreview, finalFocus, apply, cancel } = useTemplateApplication({
    active: galleryActive,
    onApply,
    cancelApply,
    prompt,
    onApplied: () => setSelected(undefined),
  });
  const applyLink = useEffectEvent(() => {
    if (remix) void apply(remix);
  });
  const pendingLink = restoring ? undefined : remix?.key;
  useEffect(() => {
    if (pendingLink) applyLink();
  }, [pendingLink]);
  function preview(example: PlaygroundExample, element: HTMLButtonElement) {
    cancel();
    recordArtworkEvent('artwork_preview', model, example);
    startPreview(element);
    setActive(undefined);
    setSelected(example);
  }
  function close() {
    cancel();
    setSelected(undefined);
  }
  return (
    <div className="@container min-w-0">
      {examples.length > 0 ? (
        <div
          role="list"
          className="grid min-w-0 auto-rows-[8px] grid-cols-2 items-start gap-3 @min-[30rem]:grid-cols-3 @min-[40rem]:grid-cols-4 @min-[44rem]:grid-cols-5"
        >
          {examples.map((example) => (
            <MasonryItem
              key={example.key}
              onImpression={() => recordArtworkEvent('artwork_impression', model, example)}
            >
              <div className="overflow-hidden rounded-xl bg-surface-subtle transition-colors hover:bg-surface-low">
                <button
                  type="button"
                  aria-label={example.title}
                  ref={(element) => {
                    if (element && selected?.key === example.key) rememberTrigger(element);
                  }}
                  className="block w-full text-start focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                  onClick={(event) => preview(example, event.currentTarget)}
                  onMouseEnter={() => setActive(example.key)}
                  onMouseLeave={() => setActive(undefined)}
                  onFocus={() => setActive(example.key)}
                  onBlur={() => setActive(undefined)}
                >
                  <ShowcaseCardMedia
                    example={example}
                    kind={kind}
                    active={galleryActive && !selected && active === example.key}
                  />
                  <span className="block truncate px-2 pt-2 text-xs font-semibold">
                    {example.title}
                  </span>
                  <span className="block truncate px-2 pt-0.5 font-mono-tabular text-[11px] text-on-surface-variant">
                    {modelName}
                  </span>
                </button>
                <div className="p-2">
                  <ShowcaseAction
                    example={example}
                    capabilities={capabilities}
                    preparing={preparing}
                    onApply={() => void apply(example)}
                    onRefresh={refresh}
                  />
                </div>
              </div>
            </MasonryItem>
          ))}
        </div>
      ) : (
        <p className="px-6 py-12 text-center text-sm text-on-surface-variant">{t('noExamples')}</p>
      )}
      <ShowcaseFeedback error={error} onRefresh={refresh} />
      <MediaDialog
        title={selected?.title ?? t('examples')}
        closeLabel={t('close')}
        open={galleryActive && Boolean(selected)}
        onOpenChange={(open) => {
          if (!open) close();
        }}
        finalFocus={finalFocus}
      >
        {selected && (
          <ShowcasePreview
            example={selected}
            capabilities={capabilities}
            onRefresh={refresh}
            kind={kind}
            modelName={modelName}
            preparing={preparing}
            error={error}
            onApply={() => void apply(selected)}
          />
        )}
      </MediaDialog>
    </div>
  );
}

function useLinkedExample(
  examples: readonly PlaygroundExample[],
  capabilities?: VisualCapabilities,
) {
  const search = useSearchParams();
  const path = usePathname();
  const id = search?.get('showcase');
  const continued = search?.has('continuation');
  const linked =
    id && !continued ? examples.find((example) => example.showcase?.id === id) : undefined;
  const remix =
    path === '/studio' &&
    linked?.showcase?.usage === 'remix' &&
    linked.showcase.recipe &&
    supportsShowcaseRecipe(linked.showcase.recipe, capabilities)
      ? linked
      : undefined;
  return { linked, remix };
}

function useTemplateApplication({
  active,
  onApply,
  cancelApply,
  prompt,
  onApplied,
}: {
  active: boolean;
  onApply: (example: PlaygroundExample) => Promise<boolean>;
  cancelApply: () => void;
  prompt: RefObject<HTMLTextAreaElement | null>;
  onApplied: () => void;
}) {
  const trigger = useRef<HTMLButtonElement | null>(null);
  const applied = useRef(false);
  const interaction = useRef(0);
  function cancel() {
    interaction.current++;
    cancelApply();
  }
  const cancelOnUnmount = useEffectEvent(cancel);
  useEffect(() => {
    if (!active) cancelOnUnmount();
    return () => cancelOnUnmount();
  }, [active]);
  async function apply(example: PlaygroundExample) {
    const current = ++interaction.current;
    const success = await onApply(example);
    if (interaction.current !== current) return;
    if (success) {
      applied.current = true;
      onApplied();
      prompt.current?.focus();
      prompt.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }
  function rememberTrigger(element: HTMLButtonElement) {
    trigger.current = element;
  }
  function startPreview(element: HTMLButtonElement) {
    rememberTrigger(element);
    applied.current = false;
  }
  return {
    rememberTrigger,
    startPreview,
    finalFocus: () => (applied.current ? prompt.current : trigger.current),
    apply,
    cancel,
  };
}
function MasonryItem({
  children,
  onImpression,
}: {
  children: ReactNode;
  onImpression: () => void;
}) {
  const impression = useRef(onImpression);
  const content = useRef<HTMLDivElement>(null);
  const [span, setSpan] = useState<number>();
  useEffect(() => {
    const element = content.current;
    const grid = element?.closest('[role="list"]');
    if (!element || !grid) return () => {};
    function measure() {
      if (!element || !grid) return;
      const { height } = element.getBoundingClientRect();
      const style = getComputedStyle(grid);
      const row = Number.parseFloat(style.gridAutoRows);
      const gap = Number.parseFloat(style.rowGap);
      if (height > 0 && row > 0 && gap >= 0)
        setSpan(Math.max(1, Math.ceil((height + gap) / (row + gap))));
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    const visibility = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        impression.current();
        visibility.disconnect();
      }
    });
    visibility.observe(element);
    return () => {
      observer.disconnect();
      visibility.disconnect();
    };
  }, []);
  return (
    <div
      role="listitem"
      className="min-w-0"
      style={{ gridRowEnd: span ? `span ${span}` : undefined }}
    >
      <div ref={content}>{children}</div>
    </div>
  );
}

function recordArtworkEvent(
  event: 'artwork_impression' | 'artwork_preview',
  model: PlaygroundModel,
  example: PlaygroundExample,
) {
  if (!example.showcase) return;
  const value = artworkEvent(event, model, example.showcase);
  if (value) emitCreationEvent(value);
}
