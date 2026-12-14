'use client';
import { useTranslations } from '../../lib/i18n';

import { CheckSquare, KeyRound, Shield } from 'lucide-react';
import { Link } from '../../lib/navigation';
import { PublishedLink } from '../site';
import { CopyButton } from '../../components/ui/copy-button';
import { ClosingCta } from '../../components/ui/closing-cta';
import { cn } from '../../lib/cn';
import { CODING_CONFIG_CARDS, type CodingModelRow } from './coding-agents-data';

function CodingModelsSection({ codingModels }: { codingModels: readonly CodingModelRow[] }) {
  const t = useTranslations('codingAgents');
  if (codingModels.length === 0) return null;
  return (
    <section className="mx-auto max-w-[1240px] px-6 pb-20">
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="font-heading text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
            {t('models')}
          </h2>
          <p className="mt-1.5 text-sm text-on-surface-variant">{t('published')}</p>
        </div>
        <Link
          href="/models?category=text"
          className="text-sm font-semibold text-brand-secondary hover:underline"
        >
          {t('all')}
        </Link>
      </div>

      <div className="overflow-hidden rounded-[28px] bg-card ambient-card">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-start text-sm">
            <thead className="bg-surface-subtle">
              <tr className="border-b border-divider font-mono-tabular text-[11px] text-outline uppercase">
                <th className="px-6 py-4 font-semibold">{t('model')}</th>
                <th className="px-6 py-4 font-semibold">{t('protocol')}</th>
                <th className="px-6 py-4 font-semibold">{t('rate')}</th>
                <th className="px-6 py-4 font-semibold">{t('savings')}</th>
                <th className="px-6 py-4 text-end font-semibold">{t('action')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-divider">
              {codingModels.map((model) => (
                <tr key={model.slug} className="transition-colors hover:bg-surface-low/60">
                  <td className="px-6 py-4">
                    <div className="font-semibold text-foreground">{model.name}</div>
                    <div className="font-mono-tabular mt-0.5 text-xs text-outline">
                      {model.modelId} · {model.developer}
                    </div>
                  </td>
                  <td className="px-6 py-4">
                    <span className="rounded-full bg-surface-low px-2.5 py-1 text-xs font-medium text-on-surface-variant">
                      {model.supportsChat ? 'OpenAI' : '—'}
                    </span>
                  </td>
                  <td className="font-mono-tabular px-6 py-4 text-xs font-bold text-brand-teal dark:text-brand-sky">
                    {model.rateLabel}
                  </td>
                  <td className="px-6 py-4">
                    {model.discountLabel ? (
                      <span className="font-mono-tabular rounded-full bg-savings-surface px-2.5 py-0.5 text-[11px] font-semibold text-savings-foreground">
                        {model.discountLabel}
                      </span>
                    ) : (
                      <span className="font-mono-tabular rounded-full bg-surface-low px-2.5 py-0.5 text-[11px] text-on-surface-variant">
                        {model.standardRate ? t('direct') : '—'}
                      </span>
                    )}
                  </td>
                  <td className="px-6 py-4 text-end">
                    <Link
                      href={`/models/${model.slug}`}
                      className="inline-flex rounded-full bg-surface-low px-3.5 py-1.5 text-xs font-semibold text-foreground transition-colors hover:bg-primary hover:text-primary-foreground"
                    >
                      {t('open')}
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}

const GOVERNANCE_CARDS = [
  {
    icon: Shield,
    tone: 'bg-brand-amber/20 text-brand-amber',
    title: 'budgetTitle',
    body: 'budgetBody',
  },
  {
    icon: CheckSquare,
    tone: 'bg-brand-sky/20 text-brand-sky',
    title: 'allowTitle',
    body: 'allowBody',
  },
  {
    icon: KeyRound,
    tone: 'bg-emerald-500/20 text-emerald-400',
    title: 'revokeTitle',
    body: 'revokeBody',
  },
] as const;

export function CodingAgentsBottomSections({
  codingModels,
}: {
  codingModels: readonly CodingModelRow[];
}) {
  const t = useTranslations('codingAgents');
  return (
    <>
      <section className="mx-auto max-w-[1240px] px-6 pb-20">
        <div className="mb-8">
          <p className="font-mono-tabular mb-2 text-xs font-semibold tracking-widest text-brand-secondary uppercase">
            {t('recipes')}
          </p>
          <h2 className="font-heading text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
            {t('files')}
          </h2>
        </div>
        <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
          {CODING_CONFIG_CARDS.map((card) => (
            <div key={card.name} className="flex flex-col rounded-[24px] bg-card p-6 ambient-card">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <h3 className="font-heading text-base font-bold text-foreground">{card.name}</h3>
                  <span
                    className={cn(
                      'rounded-full px-2.5 py-0.5 text-[11px] font-semibold',
                      card.badgeTone,
                    )}
                  >
                    {card.badge}
                  </span>
                </div>
                <code className="font-mono-tabular rounded-full bg-surface-low px-2.5 py-0.5 text-[11px] text-on-surface-variant">
                  {card.title}
                </code>
              </div>
              <div className="relative overflow-hidden rounded-2xl bg-obsidian-elevated p-4 text-white">
                <CopyButton
                  value={card.code}
                  label={t('copy')}
                  copiedLabel={t('copied')}
                  className="absolute end-3 top-3 bg-white/10 px-2.5 py-1 text-[11px] text-white hover:bg-white/20"
                />
                <pre className="font-mono-tabular overflow-x-auto pe-16 text-xs leading-relaxed text-sky-200">
                  <code>{card.code}</code>
                </pre>
              </div>
            </div>
          ))}
        </div>
      </section>

      <CodingModelsSection codingModels={codingModels} />

      <section className="dark-band-shader px-6 py-16 text-white">
        <div className="mx-auto max-w-[1240px]">
          <div className="mb-10 max-w-2xl">
            <p className="font-mono-tabular mb-2 text-xs font-semibold tracking-widest text-tertiary-container uppercase">
              {t('cost')}
            </p>
            <h2 className="font-heading text-3xl font-bold tracking-tight text-white sm:text-4xl">
              {t('control')}
            </h2>
          </div>
          <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
            {GOVERNANCE_CARDS.map((card) => {
              const Icon = card.icon;
              return (
                <div
                  key={card.title}
                  className="rounded-2xl bg-white/[0.04] p-6 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] backdrop-blur-md"
                >
                  <span
                    className={cn(
                      'mb-4 inline-flex size-9 items-center justify-center rounded-full',
                      card.tone,
                    )}
                  >
                    <Icon className="size-4" aria-hidden="true" />
                  </span>
                  <h3 className="font-heading text-base font-bold text-white">{t(card.title)}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-white/70">{t(card.body)}</p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      <div className="bg-canvas">
        <ClosingCta
          variant="canvas"
          title={t('closing')}
          actions={
            <>
              <PublishedLink
                link={{
                  kind: 'action',
                  action: 'console',
                  section: 'keys',
                  label: t('key'),
                }}
                className="rounded-full bg-primary px-7 py-3.5 text-sm font-semibold text-primary-foreground shadow-sm transition-colors hover:bg-primary-hover"
              >
                {t('key')} →
              </PublishedLink>
              <Link
                href="/models"
                className="rounded-full bg-card px-6 py-3.5 text-sm font-semibold text-foreground ambient-card transition-colors hover:bg-surface-low"
              >
                {t('explore')}
              </Link>
            </>
          }
        />
      </div>
    </>
  );
}
