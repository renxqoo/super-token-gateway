'use client';

import { type ReactNode, useRef, useState } from 'react';
import { Play, ZoomIn } from 'lucide-react';
import { getDocumentationHref } from '../../lib/documentation';
import { useLocale } from '../../lib/i18n';
import { PublishedLink } from '../site';
import { ClosingCta } from '../../components/ui/closing-cta';
import { Dialog } from '../../components/ui/dialog';
import { cn } from '../../lib/cn';
import { CLI_GUARDRAILS } from './cli-mcp-data';
import { useCliMcpLabels } from './cli-mcp-labels';

const workflows = [
  {
    image: '/assets/v1/cli-perfume.jpg',
    alt: 'imageAlt',
    prompt: 'promptImage',
    route: 'list_models → generate_image → saved',
    width: 512,
    height: 286,
  },
  {
    image: '/assets/v1/about-architecture.jpg',
    alt: 'videoAlt',
    prompt: 'promptVideo',
    route: 'generate_video → poll_task_status → output.mp4',
    width: 512,
    height: 279,
  },
] as const;

function WorkflowArt({ workflow }: { workflow: (typeof workflows)[number] }) {
  const t = useCliMcpLabels();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const { image, alt, width, height } = workflow;
  const description = t(alt);
  const video = alt === 'videoAlt';
  return (
    <>
      <button
        ref={trigger}
        type="button"
        aria-haspopup="dialog"
        aria-label={`${t('preview')} · ${description}`}
        onClick={() => setOpen(true)}
        className="group/art relative aspect-[16/10] w-full overflow-hidden rounded-2xl bg-media-surface focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        <img
          src={image}
          alt={description}
          width={width}
          height={height}
          loading="lazy"
          className="size-full object-cover"
        />
        <span
          className={cn(
            'absolute inset-0 grid place-items-center text-white transition-colors group-hover/art:bg-black/25',
            video
              ? 'bg-black/15'
              : 'opacity-0 group-hover/art:opacity-100 group-focus-visible/art:opacity-100',
          )}
        >
          <span className="grid size-14 place-items-center rounded-full bg-white/25 shadow-lg backdrop-blur-md">
            {video ? (
              <Play className="ms-1 size-5 fill-current" aria-hidden />
            ) : (
              <ZoomIn className="size-5" aria-hidden />
            )}
          </span>
        </span>
      </button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={t('preview')}
        closeLabel={t('close')}
        finalFocus={trigger}
        className="sm:max-w-3xl"
      >
        <img
          src={image}
          alt={description}
          width={width}
          height={height}
          className="max-h-[65svh] w-full rounded-xl object-contain"
        />
      </Dialog>
    </>
  );
}

function promptCode(text: ReactNode) {
  return (
    <code dir="ltr" className="font-mono-tabular text-xs text-[#0e7490] dark:text-brand-sky">
      {text}
    </code>
  );
}

export function CliMcpWorkflowShowcase() {
  const t = useCliMcpLabels();
  return (
    <section
      aria-labelledby="cli-workflows"
      className="mx-auto max-w-7xl px-4 pb-20 sm:px-6 lg:px-8"
    >
      <h2
        id="cli-workflows"
        className="mb-10 max-w-2xl font-heading text-3xl leading-[1.12] font-bold tracking-[-0.03em] sm:text-[38px]"
      >
        {t('workflow')}
      </h2>
      <div className="grid gap-7 md:grid-cols-2">
        {workflows.map((workflow) => (
          <article
            key={workflow.image}
            className="flex min-w-0 flex-col justify-between gap-5 rounded-[24px] bg-card p-6 shadow-[0_10px_36px_rgba(15,23,42,0.05)]"
          >
            <div>
              <p className="rounded-2xl bg-slate-50 p-4 text-[14.5px] leading-relaxed font-medium wrap-anywhere dark:bg-surface-low">
                &ldquo;
                {t.rich(workflow.prompt, {
                  code: promptCode,
                })}
                &rdquo;
              </p>
              <div className="font-mono-tabular mt-4 flex flex-wrap items-center gap-2 text-xs leading-normal">
                <span
                  dir="ltr"
                  className="rounded-2xl bg-slate-100 px-3 py-1 wrap-anywhere text-slate-600 dark:bg-surface-container dark:text-on-surface-variant"
                >
                  {workflow.route}
                </span>
                {workflow.alt === 'imageAlt' && (
                  <span className="rounded-full bg-emerald-50 px-3 py-1 font-semibold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                    {t('usage')}
                  </span>
                )}
              </div>
            </div>
            <WorkflowArt workflow={workflow} />
          </article>
        ))}
      </div>
    </section>
  );
}

export function CliMcpGuardrails() {
  const locale = useLocale();
  const t = useCliMcpLabels();
  return (
    <>
      <section className="bg-obsidian dark:[background:var(--dark-band-shader)] px-4 py-16 text-white [background-image:radial-gradient(ellipse_50%_60%_at_15%_50%,#f59e0b1c,transparent_70%),radial-gradient(ellipse_50%_60%_at_85%_50%,#0ea5e91f,transparent_70%)] sm:px-6 lg:px-8">
        <div className="mx-auto max-w-7xl">
          <div className="mb-10 max-w-2xl">
            <p className="font-mono-tabular mb-2.5 text-xs font-semibold tracking-[0.14em] text-brand-amber uppercase">
              {t('guards')}
            </p>
            <h2 className="font-heading text-3xl leading-normal font-bold tracking-[-0.03em] sm:text-[36px]">
              {t('safe')}
            </h2>
          </div>
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {CLI_GUARDRAILS.map((item) => (
              <div
                key={item.num}
                className="min-w-0 rounded-[20px] border border-white/10 bg-white/[0.04] p-6 wrap-anywhere backdrop-blur-md"
              >
                <h3
                  className={cn(
                    'font-mono-tabular mb-3 text-xs font-semibold dark:text-foreground',
                    item.accent,
                  )}
                >
                  {item.num} · {t(item.title)}
                </h3>
                <p className="text-[14px] leading-relaxed text-slate-300 dark:text-on-surface-variant">
                  {t(item.body)}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>
      <section className="mx-auto max-w-7xl px-4 py-20 sm:px-6 lg:px-8">
        <ClosingCta
          variant="luminous"
          className="p-7 sm:px-14 sm:py-12.5 [&>div]:max-w-none [&_h2]:tracking-[-0.03em] sm:[&_h2]:leading-[1.12] [&_p]:leading-normal [&_p]:text-slate-600 dark:[&_p]:text-on-surface-variant"
          title={t('cta')}
          description={t('ctaBody')}
          actions={
            <>
              <PublishedLink
                link={{ kind: 'action', action: 'console', section: 'keys', label: t('key') }}
                className="rounded-full bg-foreground px-6 py-3 text-[14.5px] font-semibold text-background hover:opacity-90"
              >
                {t('key')}{' '}
                <span aria-hidden="true" className="inline-block rtl:-scale-x-100">
                  →
                </span>
              </PublishedLink>
              <a
                href={getDocumentationHref(locale)}
                target="_blank"
                rel="noopener noreferrer"
                className="rounded-full bg-slate-100 px-6 py-3 text-[14.5px] font-semibold hover:bg-slate-200 dark:bg-surface-container dark:hover:bg-surface-high"
              >
                {t('ctaDocs')}
              </a>
            </>
          }
        />
      </section>
    </>
  );
}
