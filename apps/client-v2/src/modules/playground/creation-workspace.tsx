'use client';

import { StudioCodeExample } from './studio-clipboard';
import { Link } from '../../lib/navigation';
import { useStudioLabels } from './studio-labels';
import { StudioExample } from './studio-example';
import { CreationStyle } from './creation-style';
import { Tabs } from '@base-ui/react/tabs';
import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { useTranslations } from '../../lib/i18n';
import type { MediaKind, PlaygroundExample, PlaygroundModel, VisualCapabilities } from './contract';
import type { HistoryScope } from './history-contract';
import { MediaHistory } from './media-history';
import { CreationTemplates } from './creation-templates';

export function CreationWorkspace({
  showExample,
  standalone,
  restoring,
  configuration,
  modelName,
  model,
  capabilities,
  locked,
  children,
  examples,
  kind,
  prompt,
  onApply,
  cancelApply,
  preparing,
  applyError,
  tab,
  onTab,
  scope,
}: {
  showExample: boolean;
  standalone: boolean;
  restoring: boolean;
  configuration: ReactNode;
  modelName: string;
  model: PlaygroundModel;
  capabilities?: VisualCapabilities;
  locked: boolean;
  children: ReactNode;
  examples: readonly PlaygroundExample[];
  kind: MediaKind;
  prompt: RefObject<HTMLTextAreaElement | null>;
  onApply: (example: PlaygroundExample) => Promise<boolean>;
  cancelApply: () => void;
  preparing?: string;
  applyError?: string;
  tab: string;
  onTab: (value: string) => void;
  scope: HistoryScope | null;
}) {
  const creation = useTranslations('creation');
  const title = creation(kind === 'video' ? 'videoTitle' : 'imageTitle');
  const content = useRef<HTMLDivElement>(null);
  const positions = useRef<Record<string, { top: number; page: number }>>({});
  const previousTab = useRef(tab);
  function changeTab(value: string) {
    if (value === tab) return;
    positions.current[tab] = { top: content.current?.scrollTop ?? 0, page: window.scrollY };
    positions.current[value] ??= {
      top: 0,
      page: Math.min(
        window.scrollY,
        (content.current?.getBoundingClientRect().top ?? 0) + window.scrollY,
      ),
    };
    onTab(value);
  }
  useLayoutEffect(() => {
    if (previousTab.current === tab) return;
    previousTab.current = tab;
    content.current
      ?.querySelectorAll<HTMLMediaElement>(
        '[role="tabpanel"][hidden] video, [role="tabpanel"][hidden] audio',
      )
      .forEach((media) => media.pause());
    const position = positions.current[tab];
    if (content.current) content.current.scrollTop = position?.top ?? 0;
    if (position && window.matchMedia('(max-width: 1023px)').matches)
      window.scrollTo({ top: position.page, behavior: 'instant' });
  }, [tab]);

  return (
    <CreationStyle value>
      <section className="mx-auto grid max-w-[1232px] min-w-0 items-stretch gap-5 p-3 text-[13px] sm:p-6 lg:grid-cols-[392px_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col rounded-3xl bg-card p-5 ambient-shadow lg:self-start">
          {locked && (
            <p role="status" className="pb-3 text-xs text-on-surface-variant">
              {creation('modelLocked')}
            </p>
          )}
          {configuration}
        </div>
        <div className="flex min-w-0 flex-col gap-5">
          <section className="min-w-0 rounded-3xl bg-card p-4 ambient-shadow sm:p-5">
            {standalone ? (
              <h2 className="sr-only">{title}</h2>
            ) : (
              <h1 className="mb-3 text-base font-bold">{title}</h1>
            )}
            {showExample && <StudioExample examples={examples} kind={kind} modelName={modelName} />}
            {children}
            <StudioCodeExample code={model.curlExample} />
          </section>
          <div
            ref={content}
            role="region"
            aria-label={title}
            onScroll={(event) => {
              positions.current[tab] = { top: event.currentTarget.scrollTop, page: window.scrollY };
            }}
            className="min-w-0 flex-1 rounded-3xl bg-card px-4 pb-5 ambient-shadow [scrollbar-width:thin] sm:px-5 lg:min-h-[228px] lg:overflow-y-auto lg:[contain:size]"
          >
            <Tabs.Root value={tab} onValueChange={changeTab}>
              <CreationViewTabs kind={kind} />
              <Tabs.Panel
                value="generations"
                keepMounted
                hidden={tab !== 'generations'}
                className="min-w-0"
              >
                <CreationTemplates
                  restoring={restoring}
                  active={tab === 'generations'}
                  examples={examples}
                  modelName={modelName}
                  model={model}
                  capabilities={capabilities}
                  kind={kind}
                  prompt={prompt}
                  onApply={onApply}
                  cancelApply={cancelApply}
                  preparing={preparing}
                  error={applyError}
                />
              </Tabs.Panel>
              <Tabs.Panel
                value="history"
                keepMounted
                hidden={tab !== 'history'}
                className="min-w-0"
              >
                <MediaHistory active={tab === 'history'} scope={scope} />
              </Tabs.Panel>
            </Tabs.Root>
          </div>
        </div>
      </section>
    </CreationStyle>
  );
}

function CreationViewTabs({ kind }: { kind: MediaKind }) {
  const creation = useTranslations('creation');
  const labels = useStudioLabels();
  const title = creation(kind === 'video' ? 'videoTitle' : 'imageTitle');
  const tabStyle =
    'inline-flex min-h-7 min-w-0 items-center justify-center rounded-full px-3 py-1 text-xs font-medium text-on-surface-variant hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring data-active:bg-primary data-active:text-primary-foreground';
  return (
    <div className="sticky top-16 z-10 flex flex-wrap items-center gap-3 bg-card pt-5 pb-4 lg:top-0">
      <h2 className="text-[15px] font-bold tracking-tight">
        {labels(kind === 'video' ? 'queue' : 'recent')}
      </h2>
      <Tabs.List
        aria-label={title}
        className="inline-flex max-w-full flex-wrap gap-1 rounded-full bg-surface-low p-1"
      >
        <Tabs.Tab value="generations" className={tabStyle}>
          {creation('templates')}
        </Tabs.Tab>
        <Tabs.Tab value="history" className={tabStyle}>
          {creation('myCreations')}
        </Tabs.Tab>
      </Tabs.List>
      <Link
        href="/console/usage"
        className="ms-auto text-xs font-medium text-brand-secondary hover:underline"
      >
        {labels('logs')}{' '}
        <span className="inline-block rtl:-scale-x-100" aria-hidden>
          →
        </span>
      </Link>
    </div>
  );
}
