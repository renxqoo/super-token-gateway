'use client';

import { Tabs } from '@base-ui/react/tabs';
import { ArrowRight, ArrowUpRight, BookOpen, ChevronRight } from 'lucide-react';
import { CopyButton } from '../../components/ui/copy-button';
import { useTranslations } from '../../lib/i18n';
import { usePublishedSite } from '../site';

import type { PublicHome } from './published-home-contract';
import { useRef, useState } from 'react';
import { Link } from '../../lib/navigation';

type Step = PublicHome['walkthrough']['steps'][number];

function StepTab({ step, index }: { step: Step; index: number }) {
  return (
    <Tabs.Tab
      value={step.id}
      className="group relative flex min-w-0 flex-1 items-center gap-3 rounded-2xl px-3 py-3 text-start outline-offset-2 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-cyan-600 dark:focus-visible:outline-ring data-active:bg-[#eef8fa] sm:gap-4 sm:p-4 lg:p-5 dark:hover:bg-white/5 dark:data-active:bg-white/10"
    >
      <span
        aria-hidden="true"
        className="font-mono-tabular grid size-8 shrink-0 place-items-center rounded-full bg-white text-xs font-semibold text-slate-500 ring-1 ring-slate-200 transition-colors group-data-active:bg-[#0e7490] group-data-active:text-white group-data-active:ring-transparent sm:size-9 dark:bg-surface-container dark:text-on-surface dark:ring-white/15 dark:group-data-active:bg-primary dark:group-data-active:text-primary-foreground"
      >
        {String(index + 1).padStart(2, '0')}
      </span>
      <span className="min-w-0 flex-1 wrap-anywhere">
        <span className="font-heading block text-[15px] leading-snug font-semibold tracking-[-0.01em] text-[#0B0E14] sm:text-[17px] dark:text-foreground">
          {step.title}
        </span>
        {step.body && (
          <span className="mt-1.5 hidden text-sm leading-relaxed text-pretty text-slate-600 lg:block dark:text-muted-foreground">
            {step.body}
          </span>
        )}
      </span>
      <ChevronRight
        aria-hidden="true"
        className="size-4 shrink-0 text-slate-400 transition-colors group-hover:text-cyan-700 group-data-active:text-cyan-700 rtl:rotate-180 dark:group-hover:text-foreground dark:group-data-active:text-foreground"
      />
    </Tabs.Tab>
  );
}

function StepPanel({ step, apiBaseUrl }: { step: Step; apiBaseUrl?: string | null }) {
  const t = useTranslations('homeUi.api');
  const docs = useTranslations('docs');
  const dialog = useRef<HTMLDialogElement>(null);
  const docsUrl = usePublishedSite()?.header.docsUrl;
  const paths = {
    createKey: '/console/keys?create=1',
    findModelId: '/models',
    setBaseUrl: docsUrl,
    sendRequest: '#workbench',
    reviewUsage: '/console/usage',
  };
  const href = paths[step.action];
  const label = (
    <>
      {step.title}
      <ArrowRight className="size-4 rtl:rotate-180" aria-hidden="true" />
    </>
  );
  const picture = (
    <picture>
      {step.darkScreenshot && (
        <source media="(prefers-color-scheme:dark)" srcSet={step.darkScreenshot.url} />
      )}
      <img
        loading="lazy"
        className="max-h-[75vh] w-full rounded-xl object-contain"
        src={step.screenshot.url}
        alt={step.alt}
      />
    </picture>
  );
  return (
    <Tabs.Panel
      value={step.id}
      className="flex min-w-0 flex-col justify-between gap-5 p-4 sm:p-6 [&[inert]]:hidden"
    >
      <button
        type="button"
        className="relative my-auto block aspect-[8/5] max-h-[75vh] w-full shrink-0 cursor-zoom-in overflow-hidden rounded-xl [&>picture]:absolute [&>picture]:inset-0 [&>picture>img]:size-full"
        onClick={() => dialog.current?.showModal()}
      >
        {picture}
      </button>
      <dialog
        aria-label={step.title}
        ref={dialog}
        className="m-auto w-[94vw] max-w-6xl rounded-2xl bg-card p-4 backdrop:bg-black/65"
      >
        <button
          type="button"
          aria-label={step.title}
          className="w-full cursor-zoom-out"
          onClick={() => dialog.current?.close()}
        >
          {picture}
        </button>
      </dialog>
      {step.action === 'setBaseUrl' && apiBaseUrl && (
        <div className="flex flex-wrap items-center justify-center gap-2">
          <bdi dir="ltr" className="font-mono-tabular text-sm break-all">
            {apiBaseUrl}
          </bdi>
          <CopyButton
            value={apiBaseUrl}
            label={docs('copy')}
            copiedLabel={t('copied')}
            failedLabel={t('copyFailed')}
            className="min-h-9 rounded-lg bg-surface-container px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring"
          />
        </div>
      )}
      {href && (
        <div
          className={`items-center gap-2 font-semibold text-brand-teal [&>a]:inline-flex [&>a]:items-center [&>a]:gap-2 ${step.action === 'sendRequest' ? 'hidden group-has-[#workbench]/examples:inline-flex' : 'inline-flex'}`}
        >
          {step.action === 'setBaseUrl' || step.action === 'sendRequest' ? (
            <a href={href}>{label}</a>
          ) : (
            <Link href={href}>{label}</Link>
          )}
        </div>
      )}
    </Tabs.Panel>
  );
}
export function HomeWalkthrough({
  title,
  steps,
  docsLabel,
  apiBaseUrl,
}: PublicHome['walkthrough'] & { apiBaseUrl?: string | null }) {
  const docsUrl = usePublishedSite()?.header.docsUrl;
  const [first] = steps;
  const [selected, setSelected] = useState<string | null>(null);
  if (!first) return null;
  const active = steps.find((step) => step.id === selected) ?? first;
  return (
    <section className="mx-auto max-w-[1192px] px-4 py-12 sm:px-6" id="console">
      <div className="rounded-[28px] bg-white p-4 shadow-[0_10px_36px_rgba(15,23,42,0.05)] sm:p-8 lg:p-9 dark:bg-card">
        <div className="mb-5 flex flex-col items-start justify-between gap-3 px-1 pt-2 sm:mb-7 sm:flex-row sm:items-center sm:gap-6 sm:p-0">
          <h2 className="font-heading text-[26px] leading-[1.15] font-bold tracking-[-0.03em] text-balance wrap-anywhere text-[#0B0E14] sm:text-[34px] dark:text-foreground">
            {title}
          </h2>
          {docsUrl && (
            <a
              href={docsUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-10 max-w-full shrink-0 items-center gap-2 rounded-lg text-sm font-semibold wrap-anywhere text-cyan-700 outline-offset-4 transition-colors hover:text-cyan-900 focus-visible:outline-2 sm:max-w-[35%] dark:text-brand dark:hover:text-brand-secondary-dim"
            >
              <BookOpen className="size-4 shrink-0" aria-hidden="true" />
              {docsLabel}
              <ArrowUpRight className="size-4 shrink-0 rtl:-rotate-90" aria-hidden="true" />
            </a>
          )}
        </div>

        <Tabs.Root
          orientation="vertical"
          value={active.id}
          onValueChange={setSelected}
          className="grid min-w-0 grid-cols-1 gap-4 sm:gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-9"
        >
          <Tabs.List
            activateOnFocus
            aria-label={title}
            className="flex min-w-0 flex-col gap-1 sm:gap-2"
          >
            {steps.map((step, index) => (
              <StepTab key={step.id} step={step} index={index} />
            ))}
          </Tabs.List>
          <div className="grid min-w-0 text-sm leading-relaxed wrap-anywhere text-slate-600 lg:hidden dark:text-muted-foreground">
            {steps.map((step) => (
              <p
                key={step.id}
                className={
                  step.id === active.id
                    ? 'col-start-1 row-start-1'
                    : 'invisible col-start-1 row-start-1'
                }
              >
                {step.body}
              </p>
            ))}
          </div>
          <div className="grid min-w-0 grid-rows-[1fr_auto_auto] overflow-hidden rounded-[20px] bg-[#eff3f7] ring-1 ring-slate-200/70 dark:bg-surface-low dark:ring-white/10">
            {steps.map((step) => (
              <StepPanel apiBaseUrl={apiBaseUrl} key={step.id} step={step} />
            ))}
          </div>
        </Tabs.Root>
      </div>
    </section>
  );
}
