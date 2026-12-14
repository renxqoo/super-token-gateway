'use client';
import { useTranslations } from '../../lib/i18n';

import { useState } from 'react';
import { ArrowRight, Puzzle, Terminal, Zap } from 'lucide-react';
import { Link } from '../../lib/navigation';
import { PublishedLink } from '../site';
import { CopyButton } from '../../components/ui/copy-button';
import { EndpointPill } from '../../components/ui/endpoint-pill';
import { cn } from '../../lib/cn';
import {
  CODING_PLATFORMS as PLATFORMS,
  type AgentPlatform,
  type CodingModelRow,
} from './coding-agents-data';
import { CodingAgentsBottomSections } from './coding-agents-sections';

export type { CodingModelRow } from './coding-agents-data';

function CodingAgentsHero() {
  const t = useTranslations('codingAgents');
  return (
    <section className="hero-shader-bg relative overflow-hidden rounded-b-[36px] px-6 pt-28 pb-16 text-white">
      <div className="relative z-10 mx-auto max-w-[1240px]">
        <div className="mx-auto max-w-4xl text-center">
          <div className="font-mono-tabular mb-7 inline-flex items-center gap-2 rounded-full bg-white/10 px-3.5 py-1.5 text-[11px] tracking-wider text-sky-200 uppercase dark:text-on-surface">
            <span className="size-1.5 rounded-full bg-brand-amber" aria-hidden="true" />
            <span>{t('badge')}</span>
          </div>

          <h1 className="font-heading text-4xl leading-[1.06] font-extrabold tracking-[-0.04em] text-white sm:text-5xl lg:text-[60px]">
            {t('prefix')}{' '}
            <span className="bg-gradient-to-r from-[#38bdf8] via-[#7dd3fc] to-[#f59e0b] bg-clip-text text-transparent dark:from-foreground dark:via-on-surface dark:to-muted-foreground">
              Claude Code, OpenAI Codex
            </span>{' '}
            {t('suffix')}
          </h1>

          <p className="mx-auto mt-6 max-w-2xl text-base leading-relaxed text-white/75 sm:text-lg">
            {t('intro')}
            <code className="font-mono-tabular rounded bg-white/10 px-1.5 py-0.5 text-sm text-sky-300 dark:text-foreground">
              https://api.oneaster.ai/v1
            </code>
            {t('introEnd')}
          </p>

          <div className="mt-9 mb-5 flex flex-wrap items-center justify-center gap-3">
            <PublishedLink
              link={{ kind: 'action', action: 'console', section: 'keys', label: t('key') }}
              className="inline-flex items-center gap-1.5 rounded-full bg-white px-6 py-3 text-sm font-semibold text-obsidian shadow-lg transition-all hover:bg-white/90 active:scale-95"
            >
              <span>{t('key')}</span>
              <ArrowRight className="size-4" aria-hidden="true" />
            </PublishedLink>
            <EndpointPill
              endpoint="https://api.oneaster.ai/v1"
              copyValue="https://api.oneaster.ai/v1"
              variant="dark"
              className="px-5 py-3 text-sm"
            />
          </div>

          <div className="mb-14">
            <Link
              href="/cli-mcp"
              className="inline-flex items-center gap-1.5 text-xs text-white/65 transition-colors hover:text-sky-300 dark:hover:text-foreground"
            >
              <span>{t('guide')}</span>
              <span className="font-medium text-sky-400 dark:text-on-surface">{t('tools')}</span>
            </Link>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div className="rounded-2xl bg-white/[0.04] p-6 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] backdrop-blur-md">
            <div className="mb-3 flex items-center justify-between">
              <span className="font-mono-tabular text-xs tracking-wider text-brand-amber uppercase">
                Anthropic
              </span>
              <Terminal className="size-4 text-white/50" aria-hidden="true" />
            </div>
            <h3 className="mb-1.5 text-base font-bold text-white">Anthropic Messages API</h3>
            <p className="text-sm leading-relaxed text-white/65">
              {t('anthropic')}
              <code className="font-mono-tabular text-xs text-white/90">
                ANTHROPIC_BASE_URL
              </code> +{' '}
              <code className="font-mono-tabular text-xs text-white/90">ANTHROPIC_AUTH_TOKEN</code>
              ).
            </p>
          </div>
          <div className="rounded-2xl bg-white/[0.04] p-6 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] backdrop-blur-md">
            <div className="mb-3 flex items-center justify-between">
              <span className="font-mono-tabular text-xs tracking-wider text-sky-400 dark:text-on-surface uppercase">
                OpenAI
              </span>
              <Zap className="size-4 text-white/50" aria-hidden="true" />
            </div>
            <h3 className="mb-1.5 text-base font-bold text-white">
              OpenAI Responses &amp; Chat API
            </h3>
            <p className="text-sm leading-relaxed text-white/65">{t('openAI')}</p>
          </div>
          <div className="rounded-2xl bg-white/[0.04] p-6 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] backdrop-blur-md">
            <div className="mb-3 flex items-center justify-between">
              <span className="font-mono-tabular text-xs tracking-wider text-emerald-400 uppercase dark:text-on-surface">
                IDE &amp; Agents
              </span>
              <Puzzle className="size-4 text-white/50" aria-hidden="true" />
            </div>
            <h3 className="mb-1.5 text-base font-bold text-white">{t('compatible')}</h3>
            <p className="text-sm leading-relaxed text-white/65">{t('clients')}</p>
          </div>
        </div>
      </div>
    </section>
  );
}

function snippetLineClass(line: string) {
  const highlight =
    line.includes('BASE_URL') ||
    line.includes('AUTH_TOKEN') ||
    line.includes('base_url') ||
    line.includes('BaseUrl') ||
    line.includes('API_BASE');
  if (highlight)
    return '-mx-5 border-s-2 border-brand-amber bg-brand-amber/10 px-5 text-amber-200 dark:text-foreground';
  if (line.includes('KEY') || line.includes('api_key')) return 'text-emerald-300';
  return 'text-sky-200';
}

function PlatformTerminalCard({
  active,
  osMode,
}: {
  active: AgentPlatform;
  osMode: 'unix' | 'win';
}) {
  const t = useTranslations('codingAgents');
  const snippet = osMode === 'unix' ? active.unixSnippet : active.winSnippet;
  return (
    <div className="overflow-hidden rounded-2xl bg-obsidian-elevated text-white shadow-xl lg:col-span-7">
      <div className="flex items-center justify-between gap-3 bg-white/[0.03] px-5 py-3.5">
        <div className="flex items-center gap-2">
          <span className="size-2.5 rounded-full bg-white/20" aria-hidden="true" />
          <span className="size-2.5 rounded-full bg-white/20" aria-hidden="true" />
          <span className="size-2.5 rounded-full bg-white/20" aria-hidden="true" />
          <span className="font-mono-tabular ms-2 text-xs text-white/65">
            {osMode === 'win' && active.winFileLabel ? active.winFileLabel : active.fileLabel}
          </span>
        </div>
        <CopyButton
          value={snippet}
          label={t('copySnippet')}
          copiedLabel={t('copied')}
          className="bg-white/10 text-white hover:bg-white/20"
        />
      </div>
      <pre className="font-mono-tabular overflow-x-auto px-5 py-5 text-xs leading-7 sm:text-sm">
        <code>
          {snippet.split('\n').map((line, i) => (
            <span key={i} className={cn('block', snippetLineClass(line))}>
              {line}
            </span>
          ))}
        </code>
      </pre>
      <div className="font-mono-tabular border-t border-white/[0.06] bg-white/[0.02] px-5 py-4 text-xs">
        <p className="mb-1 text-white/45">{t('verify')}</p>
        <p className="overflow-x-auto text-emerald-300">
          curl https://api.oneaster.ai/v1/models -H &quot;Authorization: Bearer
          $ONEASTER_API_KEY&quot;
        </p>
      </div>
    </div>
  );
}

function PlatformSetupWorkbench({
  active,
  osMode,
  onSelectPlatform,
  onSelectOs,
}: {
  active: AgentPlatform;
  osMode: 'unix' | 'win';
  onSelectPlatform: (id: string) => void;
  onSelectOs: (mode: 'unix' | 'win') => void;
}) {
  const t = useTranslations('codingAgents');
  return (
    <section className="mx-auto max-w-[1240px] scroll-mt-24 px-6 py-20">
      <div className="mb-8">
        <p className="font-mono-tabular mb-2 text-xs font-semibold tracking-widest text-brand-teal uppercase">
          {t('setup')}
        </p>
        <h2 className="font-heading text-3xl font-bold tracking-[-0.03em] text-foreground sm:text-4xl">
          {t('choose')}
        </h2>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {PLATFORMS.map((platform) => {
          const isSelected = platform.id === active.id;
          return (
            <button
              key={platform.id}
              type="button"
              onClick={() => onSelectPlatform(platform.id)}
              className={cn(
                'rounded-2xl p-4 text-start transition-all',
                isSelected
                  ? 'bg-primary text-primary-foreground shadow-lg'
                  : 'bg-card text-foreground ambient-card hover:bg-surface-low',
              )}
            >
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="text-sm font-bold">{platform.name}</span>
                {isSelected && (
                  <span
                    className="size-2 shrink-0 rounded-full bg-brand-amber shadow-[0_0_8px_#F59E0B] dark:shadow-none"
                    aria-hidden="true"
                  />
                )}
              </div>
              <p
                className={cn(
                  'text-xs',
                  isSelected ? 'text-primary-foreground/70' : 'text-on-surface-variant',
                )}
              >
                {platform.protocol}
              </p>
            </button>
          );
        })}
      </div>

      <div className="mt-6 grid items-start gap-8 rounded-[32px] bg-card p-6 ambient-shadow sm:p-10 lg:grid-cols-12 lg:gap-10">
        <div className="flex h-full flex-col justify-between lg:col-span-5">
          <div className="space-y-3">
            {[0, 1, 2].map((idx) => (
              <div key={idx} className={cn('rounded-2xl p-4', idx === 1 && 'bg-surface-low')}>
                <div className="flex items-start gap-3.5">
                  <span
                    className={cn(
                      'font-mono-tabular mt-0.5 text-xs font-semibold',
                      idx === 1 ? 'text-brand-amber' : 'text-text-tertiary',
                    )}
                  >
                    {String(idx + 1).padStart(2, '0')}
                  </span>
                  <div>
                    <h3 className="mb-1 text-sm font-bold text-foreground">
                      {t(`${active.id}${idx}Title`)}
                    </h3>
                    <p className="text-xs leading-relaxed text-on-surface-variant sm:text-sm">
                      {t(`${active.id}${idx}Detail`)}
                    </p>
                  </div>
                </div>
              </div>
            ))}
          </div>

          <div className="mt-6 pt-2">
            <div className="inline-flex items-center rounded-full bg-surface-container p-1">
              <button
                type="button"
                onClick={() => onSelectOs('unix')}
                className={cn(
                  'rounded-full px-4 py-1.5 text-xs font-semibold transition-all',
                  osMode === 'unix'
                    ? 'bg-primary text-primary-foreground'
                    : 'text-on-surface-variant hover:text-foreground',
                )}
              >
                macOS / Linux
              </button>
              <button
                type="button"
                onClick={() => onSelectOs('win')}
                className={cn(
                  'rounded-full px-4 py-1.5 text-xs font-semibold transition-all',
                  osMode === 'win'
                    ? 'bg-primary text-primary-foreground'
                    : 'text-on-surface-variant hover:text-foreground',
                )}
              >
                Windows PowerShell
              </button>
            </div>
          </div>
        </div>

        <PlatformTerminalCard active={active} osMode={osMode} />
      </div>
    </section>
  );
}

export function CodingAgentsPage({ codingModels }: { codingModels: readonly CodingModelRow[] }) {
  const [platformId, setPlatformId] = useState('claude');
  const [osMode, setOsMode] = useState<'unix' | 'win'>('unix');
  const [defaultPlatform] = PLATFORMS;
  const active = PLATFORMS.find((p) => p.id === platformId) ?? defaultPlatform;

  return (
    <main id="main" className="min-h-[80vh] bg-canvas">
      <CodingAgentsHero />
      {active && (
        <PlatformSetupWorkbench
          active={active}
          osMode={osMode}
          onSelectPlatform={setPlatformId}
          onSelectOs={setOsMode}
        />
      )}
      <CodingAgentsBottomSections codingModels={codingModels} />
    </main>
  );
}
