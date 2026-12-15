'use client';

import { useEffect, useState } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  AudioLines,
  Type,
  Video,
  ImageIcon,
} from 'lucide-react';
import { useTranslations } from '../../lib/i18n';
import { CopyButton } from '../../components/ui/copy-button';
import { Skeleton } from '../../components/ui/skeleton';
import { integrationLanguageName } from '../models/home';
import { PublishedLink } from '../site';
import type { HomeApiExample } from './home-api-contract';
import type { PublicHome } from './published-home-contract';
import type { HomeMedium } from './home-showcase-contract';

function colorCodeLine(line: string) {
  const trimmed = line.trimStart();
  if (trimmed.startsWith('curl') || trimmed.startsWith('import ') || trimmed.startsWith('from ')) {
    return 'text-[#E2E8F0]';
  }
  if (
    trimmed.startsWith('-H') ||
    trimmed.includes('Authorization') ||
    trimmed.includes('Content-Type')
  ) {
    return 'text-[#34D399]';
  }
  if (trimmed.includes('jq -r') || trimmed.startsWith('https://')) {
    return 'text-[#38BDF8]';
  }
  if (trimmed.startsWith('-d') || trimmed.startsWith('"') || trimmed.includes('":')) {
    return 'text-[#F59E0B]';
  }
  return 'text-[#E2E8F0]';
}

type Snippet = HomeApiExample['examples'][number];

function CodeBlockContent({ snippets }: { snippets: Snippet[] }) {
  const t = useTranslations('homeUi.api');
  const [key, setKey] = useState('curl');
  const selected = snippets.find((item) => item.key === key) ?? snippets[0];
  const language = integrationLanguageName(selected);
  return (
    <>
      <div className="flex min-w-0 shrink-0 items-center gap-2 border-b border-white/10 px-3 py-2 sm:px-4">
        <div
          role="group"
          aria-label={t('language')}
          className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:thin]"
        >
          {snippets.map((item) => (
            <button
              key={item.key}
              type="button"
              aria-pressed={item.key === selected.key}
              onClick={() => setKey(item.key)}
              className="min-h-9 shrink-0 rounded-lg px-2 text-xs font-medium text-slate-300 dark:text-on-surface-variant hover:bg-white/5 dark:hover:text-foreground hover:text-white focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan-300 dark:focus-visible:outline-ring aria-pressed:bg-cyan-300/15 aria-pressed:text-cyan-200 dark:aria-pressed:bg-white/15 dark:aria-pressed:text-foreground"
            >
              {integrationLanguageName(item)}
            </button>
          ))}
        </div>
        <CopyButton
          key={selected.key}
          value={selected.code}
          label={t('copy')}
          copiedLabel={t('copied')}
          failedLabel={t('copyFailed')}
          className="min-h-9 shrink-0 rounded-lg bg-white/10 px-2.5 text-slate-100 hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-cyan-300 dark:focus-visible:outline-ring max-sm:[&>span]:sr-only"
        />
      </div>
      <pre
        key={selected.key}
        dir="ltr"
        tabIndex={0}
        aria-label={t('codeLabel', { language })}
        className="font-mono-tabular min-h-28 flex-1 overflow-auto px-4 py-3 text-left text-xs leading-5 text-slate-200 outline-offset-[-3px] focus-visible:outline-2 focus-visible:outline-cyan-300 dark:focus-visible:outline-ring sm:px-5 [scrollbar-width:thin]"
      >
        <code>
          {selected.code.split('\n').map((line, index) => (
            <span key={index} className="block">
              <span
                aria-hidden="true"
                className="me-3 inline-block w-4 text-end text-slate-500 select-none dark:text-muted-foreground"
              >
                {index + 1}
              </span>
              <span className={colorCodeLine(line)}>{line}</span>
            </span>
          ))}
        </code>
      </pre>
      {selected.requirements.length > 0 && (
        <details
          key={`${selected.key}-setup`}
          className="group max-h-[30%] shrink-0 overflow-auto border-t border-white/10 text-xs leading-relaxed text-slate-300 sm:max-h-[36%] [scrollbar-width:thin]"
        >
          <summary className="flex min-h-10 cursor-pointer list-none items-center gap-2 px-4 hover:text-white focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan-300 dark:focus-visible:outline-ring sm:px-5">
            <ChevronDown
              className="size-3.5 transition-transform group-open:rotate-180"
              aria-hidden="true"
            />
            {t('requirements')}
          </summary>
          <div className="space-y-2 px-4 pb-4 sm:px-5">
            <pre
              dir="ltr"
              className="font-mono-tabular text-left wrap-anywhere whitespace-pre-wrap text-slate-200"
            >
              {selected.requirements.join('\n')}
            </pre>
          </div>
        </details>
      )}
    </>
  );
}

const mediumIcons = { text: Type, image: ImageIcon, video: Video, audio: AudioLines };

export function HomeApi({
  examples,
  home: { apiExamples },
}: {
  examples: HomeApiExample[];
  home: { apiExamples: Omit<PublicHome['apiExamples'], 'items'> };
}) {
  const t = useTranslations('homeUi.api');
  const ux = useTranslations('modelUX');
  const category = useTranslations('homeUi.catalog');
  const [activeMedium, setActiveMedium] = useState<HomeMedium | null>(null);
  const available = examples.filter(
    (item) => item.state === 'ready' && item.name && item.examples.length > 0,
  );
  const current = available.find((item) => item.medium === activeMedium) ?? available[0];
  const visible = Boolean(current);
  useEffect(() => {
    if (!visible || window.location.hash !== '#workbench') return;
    function revealExamples() {
      if (window.location.hash === '#workbench') {
        document
          .getElementById('workbench')
          ?.scrollIntoView({ block: 'start', behavior: 'instant' });
      }
    }
    if (document.readyState === 'complete') return revealExamples();
    window.addEventListener('load', revealExamples, { once: true });
    return () => window.removeEventListener('load', revealExamples);
  }, [visible]);
  if (!current) return null;

  return (
    <section
      id="workbench"
      aria-labelledby="api-examples-title"
      className="mx-auto grid max-w-[1192px] scroll-mt-24 grid-cols-1 items-center gap-7 px-4 pt-4 pb-12 sm:px-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-12 lg:pt-8 lg:pb-16"
    >
      <div className="min-w-0">
        <h2
          id="api-examples-title"
          className="font-heading text-[26px] leading-[1.15] font-bold tracking-[-0.03em] text-balance wrap-anywhere text-[#0B0E14] sm:text-[34px] dark:text-foreground"
        >
          {apiExamples.title}
        </h2>
        <p className="mt-4 text-[15px] leading-relaxed text-pretty text-slate-600 dark:text-muted-foreground">
          {apiExamples.description} {apiExamples.languageIntro}
        </p>
        <div className="my-6 grid min-w-0 grid-cols-2 gap-2.5 sm:gap-3">
          {available.map((item) => {
            const Icon = mediumIcons[item.medium];
            return (
              <button
                key={item.medium}
                aria-pressed={item.medium === current.medium}
                aria-label={category(item.medium)}
                type="button"
                onClick={() => setActiveMedium(item.medium)}
                className="group flex min-h-16 min-w-0 items-center gap-2 rounded-2xl bg-white p-3 text-start last:odd:col-span-2 ring-1 ring-slate-200/80 transition-colors outline-offset-4 hover:ring-cyan-500 focus-visible:outline-2 focus-visible:outline-cyan-600 dark:focus-visible:outline-ring aria-pressed:bg-[#eef8fa] aria-pressed:ring-cyan-700 sm:gap-3 sm:p-4 dark:bg-card dark:ring-white/10 dark:hover:ring-ring dark:aria-pressed:bg-surface-low dark:aria-pressed:ring-ring"
              >
                <Icon
                  aria-hidden="true"
                  className="size-4 shrink-0 text-slate-500 group-aria-pressed:text-cyan-700 sm:size-5 dark:text-muted-foreground dark:group-aria-pressed:text-foreground"
                />
                <span className="min-w-0">
                  <span className="block text-sm font-semibold wrap-anywhere text-foreground">
                    {category(item.medium)}
                  </span>
                  {item.name && (
                    <span
                      title={item.name}
                      className="mt-0.5 block truncate text-xs text-slate-600 dark:text-on-surface"
                    >
                      {item.name}
                    </span>
                  )}
                </span>
              </button>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          {current.modelId && (
            <div className="flex w-full min-w-0 flex-wrap items-center gap-2">
              <bdi dir="ltr" className="font-mono-tabular break-all text-sm">
                {current.modelId}
              </bdi>
              <CopyButton
                key={current.modelId}
                value={current.modelId}
                label={ux('copyId')}
                copiedLabel={t('copied')}
                failedLabel={t('copyFailed')}
                className="min-h-9 rounded-lg bg-surface-container px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring"
              />
            </div>
          )}
          {apiExamples.primaryLink && (
            <PublishedLink
              link={apiExamples.primaryLink}
              className="inline-flex min-h-11 items-center gap-2 rounded-full bg-[#0B0E14] px-5 text-sm font-semibold text-white outline-offset-4 hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-cyan-600 dark:focus-visible:outline-ring dark:bg-primary dark:text-primary-foreground dark:hover:bg-primary-hover"
            >
              {apiExamples.primaryLink.label}{' '}
              <ArrowRight aria-hidden="true" className="size-4 rtl:rotate-180" />
            </PublishedLink>
          )}
          {apiExamples.secondaryLink && (
            <PublishedLink
              link={apiExamples.secondaryLink}
              className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-cyan-700 outline-offset-4 hover:text-cyan-900 focus-visible:outline-2 focus-visible:outline-cyan-600 dark:focus-visible:outline-ring dark:text-brand dark:hover:text-brand-secondary-dim"
            >
              {apiExamples.secondaryLink.label}{' '}
              <ArrowUpRight aria-hidden="true" className="size-4 rtl:-rotate-90" />
            </PublishedLink>
          )}
        </div>
      </div>
      <div className="flex h-[420px] min-w-0 flex-col overflow-hidden rounded-[20px] bg-[#0E1117] dark:bg-code-surface text-white shadow-[0_16px_40px_rgba(15,23,42,0.12)] sm:h-[460px] dark:ring-1 dark:ring-white/10">
        <CodeBlockContent key={current.medium} snippets={current.examples} />
      </div>
    </section>
  );
}

export function HomeApiLoading() {
  return (
    <section className="mx-auto max-w-[1192px] px-4 pt-4 pb-12 sm:px-6 lg:pt-8 lg:pb-16">
      <Skeleton className="h-[460px] rounded-[20px]" />
    </section>
  );
}
