'use client';

import { type ReactNode, useState } from 'react';
import { Link } from '../../lib/navigation';
import { PublishedLink } from '../site';
import { CopyButton } from '../../components/ui/copy-button';
import { cn } from '../../lib/cn';
import { CLI_MCP_TOOLS, INDEX_COMMAND } from './cli-mcp-data';
import { useCliMcpLabels } from './cli-mcp-labels';
import { CliMcpGuardrails, CliMcpWorkflowShowcase } from './cli-mcp-sections';
import { CliMcpWorkbench } from './cli-mcp-workbench';

function titleAccent(text: ReactNode) {
  return (
    <span className="bg-linear-to-r from-[#38bdf8] via-[#0ea5e9] to-[#f59e0b] bg-clip-text text-transparent dark:from-foreground dark:via-on-surface dark:to-muted-foreground">
      {text}
    </span>
  );
}

function inlineCode(text: ReactNode) {
  return (
    <code dir="ltr" className="font-mono-tabular text-[15px] text-[#38bdf8] dark:text-brand">
      {text}
    </code>
  );
}

function CliMcpHero() {
  const t = useCliMcpLabels();
  const [audience, setAudience] = useState<'human' | 'agent'>('human');
  const command = audience === 'human' ? 'npx @oneaster/mcp-server' : INDEX_COMMAND;
  return (
    <section
      id="cli-mcp"
      className="rounded-b-[36px] bg-obsidian dark:[background:var(--hero-shader)] px-4 pt-28 pb-16 text-center text-white [background-image:radial-gradient(ellipse_65%_55%_at_22%_18%,#f59e0b29,transparent_65%),radial-gradient(ellipse_65%_55%_at_78%_22%,#0ea5e92e,transparent_65%),radial-gradient(ellipse_50%_45%_at_50%_95%,#0e749024,transparent_70%)] sm:px-6 lg:px-8"
    >
      <div className="mx-auto flex max-w-4xl flex-col items-center">
        <div className="mb-8 inline-flex max-w-full rounded-full bg-white/10 p-1 backdrop-blur-md">
          {(['human', 'agent'] as const).map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={audience === option}
              onClick={() => setAudience(option)}
              className={cn(
                'min-w-0 rounded-full px-2.5 py-1.5 text-[13px] leading-normal font-medium wrap-anywhere text-white/75 transition-colors hover:text-white focus-visible:outline-2 aria-pressed:bg-white aria-pressed:font-semibold aria-pressed:text-[#0b0d12] dark:aria-pressed:text-primary-foreground aria-pressed:shadow-sm sm:px-4',
                option === 'agent' && 'font-mono-tabular',
              )}
            >
              {t(option)}
            </button>
          ))}
        </div>
        <h1 className="font-heading text-4xl leading-[1.06] font-extrabold tracking-[-0.04em] wrap-anywhere sm:text-5xl lg:text-[62px]">
          {t.rich('title', {
            accent: titleAccent,
          })}
        </h1>
        <p className="mt-6 max-w-2xl text-base leading-relaxed text-slate-300 dark:text-on-surface sm:text-[18px]">
          {audience === 'human'
            ? t.rich('intro', {
                code: inlineCode,
              })
            : t('agentIntro')}
        </p>
        <div
          dir="ltr"
          className="mt-7 mb-8 inline-flex max-w-full items-center justify-between gap-2 rounded-full border border-white/10 bg-[#141821] dark:bg-card py-2 ps-4 pe-2 shadow-2xl sm:gap-4 sm:ps-5"
        >
          <div className="flex min-w-0 items-center gap-2.5 whitespace-nowrap">
            <span
              aria-hidden="true"
              className="font-mono-tabular text-sm text-[#f59e0b] select-none"
            >
              $
            </span>
            <code className="font-mono-tabular overflow-x-auto text-xs leading-normal text-slate-100 sm:text-[15px]">
              {command}
            </code>
          </div>
          <CopyButton
            key={command}
            value={command}
            label={t('copy')}
            copiedLabel={t('copied')}
            failedLabel={t('failed')}
            className="shrink-0 bg-white px-3 py-1.5 text-[13px] leading-normal font-semibold text-[#0b0d12] hover:bg-slate-100 dark:text-primary-foreground dark:hover:bg-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:px-4"
          />
        </div>
        <div className="flex flex-wrap items-center justify-center gap-3.5 text-[13.5px] leading-normal">
          <PublishedLink
            link={{ kind: 'action', action: 'console', section: 'keys', label: t('key') }}
            className="rounded-full bg-white px-5 py-2.5 font-semibold text-[#0b0d12] transition-colors hover:bg-slate-100 dark:text-primary-foreground dark:hover:bg-primary-hover"
          >
            {t('key')}{' '}
            <span aria-hidden="true" className="inline-block rtl:-scale-x-100">
              →
            </span>
          </PublishedLink>
          <a
            href="/llms.txt"
            target="_blank"
            rel="noopener noreferrer"
            className="font-mono-tabular rounded-full px-4 py-2.5 font-medium text-slate-300 hover:text-white"
          >
            {t('read')} <span aria-hidden="true">↗</span>
          </a>
          <Link
            href="/coding-agents"
            className="rounded-full bg-[#f59e0b]/15 px-4 py-2.5 font-medium text-[#fcd34d] hover:bg-[#f59e0b]/25 dark:bg-white/10 dark:text-foreground dark:hover:bg-white/15"
          >
            {t('guide')}{' '}
            <span aria-hidden="true" className="inline-block rtl:-scale-x-100">
              →
            </span>
          </Link>
        </div>
      </div>
    </section>
  );
}

function CliMcpToolsGrid() {
  const t = useCliMcpLabels();
  return (
    <section aria-labelledby="cli-catalog" className="mx-auto max-w-7xl px-4 py-20 sm:px-6 lg:px-8">
      <div className="mb-12 max-w-3xl">
        <p className="font-mono-tabular mb-3 text-xs font-semibold tracking-[0.14em] text-[#0e7490] uppercase dark:text-brand-sky">
          {t('catalog')}
        </p>
        <h2
          id="cli-catalog"
          className="font-heading text-3xl leading-[1.12] font-bold tracking-[-0.03em] sm:text-[40px]"
        >
          {t('tools')}
        </h2>
      </div>
      <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
        {CLI_MCP_TOOLS.map(({ icon: Symbol, iconStyle, name, cli, desc, flags }) => (
          <article
            key={name}
            className="flex min-w-0 flex-col justify-between rounded-[24px] bg-card p-7 shadow-[0_10px_36px_rgba(15,23,42,0.05)] transition-[transform,box-shadow] duration-200 hover:shadow-[0_16px_44px_rgba(15,23,42,0.08)] motion-safe:hover:-translate-y-0.5"
          >
            <div>
              <div className={cn('mb-5 grid size-11 place-items-center rounded-2xl', iconStyle)}>
                <Symbol className="size-[22px]" aria-hidden />
              </div>
              <h3
                dir="ltr"
                className="mb-2.5 flex flex-wrap items-center gap-2 text-start leading-normal"
              >
                <code className="font-mono-tabular text-[15px] font-semibold">{name}</code>
                <span className="text-slate-300" aria-hidden="true">
                  ·
                </span>
                <code className="font-mono-tabular rounded-full bg-sky-50 px-2 py-0.5 text-[12.5px] font-normal text-[#0e7490] dark:bg-white/10 dark:text-brand-sky">
                  {cli}
                </code>
              </h3>
              <p className="mb-5 text-[14.5px] leading-relaxed text-slate-600 dark:text-on-surface-variant">
                {t(desc)}
              </p>
            </div>
            <code
              dir="ltr"
              className="font-mono-tabular rounded-xl bg-slate-50 px-3.5 py-2.5 text-start text-xs leading-normal wrap-anywhere text-slate-600 dark:bg-surface-low dark:text-on-surface-variant"
            >
              {flags}
            </code>
          </article>
        ))}
      </div>
    </section>
  );
}

export function CliMcpPage() {
  return (
    <main
      id="main"
      className="bg-canvas text-base leading-normal text-foreground [font-optical-sizing:none] [&_.rounded-full]:rounded-action"
    >
      <CliMcpHero />
      <CliMcpToolsGrid />
      <CliMcpWorkbench />
      <CliMcpWorkflowShowcase />
      <CliMcpGuardrails />
    </main>
  );
}
