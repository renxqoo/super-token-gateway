import {
  AudioLines,
  Code2,
  Cpu,
  Database,
  Film,
  Image as ImageIcon,
  Layers,
  Mic,
  Sparkles,
  Terminal,
  Wand2,
  Zap,
} from 'lucide-react';
import { useTranslations } from '../../../lib/i18n';
import { cn } from '../../../lib/cn';
import type { ModelCatalogDetail } from '../model-catalog-contract';
import type { PublishedModel, PublishedModelKind } from '../published-model-contract';
import { buildHeroSpecChips, findMaxCacheDiscount } from './published-model-specs';

export function HeroSpecChipsRow({
  model,
  kind,
  catalog,
}: {
  model: PublishedModel;
  catalog: ModelCatalogDetail | null;
  kind: PublishedModelKind;
  formattingLocale: string;
}) {
  const chips = buildHeroSpecChips(model);
  const hasCacheRate = Boolean(
    catalog?.priceGroups.some((group) => group.rates.some((rate) => rate.cache === true)),
  );
  const cacheDiscount = findMaxCacheDiscount(catalog);
  if (chips.length === 0 && !hasCacheRate) return null;
  return (
    <div className="mt-6 flex flex-wrap items-center gap-2.5">
      {chips.map((chip) => (
        <span
          key={chip}
          className={cn(
            'rounded-full bg-white/10 px-3 py-1 text-xs font-medium text-white/90 backdrop-blur-md',
            kind !== 'video' && 'font-mono-tabular',
            kind === 'text' && 'bg-black/50 px-3.5 py-1.5',
          )}
        >
          {chip}
        </span>
      ))}
      {hasCacheRate && (
        <span className="font-mono-tabular rounded-full bg-emerald-500/15 px-3 py-1 text-[11px] font-semibold text-emerald-300 backdrop-blur-md">
          {cacheDiscount ? `${Math.round(cacheDiscount * 100)}% Cache Savings` : 'Prompt Caching'}
        </span>
      )}
    </div>
  );
}
function AudioFeatureIcon({ slot, className }: { slot: number; className: string }) {
  if (slot === 0) return <AudioLines className={className} aria-hidden="true" />;
  if (slot === 1) return <Mic className={className} aria-hidden="true" />;
  if (slot === 2) return <Sparkles className={className} aria-hidden="true" />;
  return <Zap className={className} aria-hidden="true" />;
}

function MediaFeatureIcon({
  kind,
  slot,
  className,
}: {
  kind: 'video' | 'image';
  slot: number;
  className: string;
}) {
  if (slot === 0) {
    return kind === 'video' ? (
      <Film className={className} aria-hidden="true" />
    ) : (
      <ImageIcon className={className} aria-hidden="true" />
    );
  }
  if (slot === 1) return <Wand2 className={className} aria-hidden="true" />;
  if (slot === 2) {
    return kind === 'video' ? (
      <Sparkles className={className} aria-hidden="true" />
    ) : (
      <Layers className={className} aria-hidden="true" />
    );
  }
  return kind === 'video' ? (
    <Zap className={className} aria-hidden="true" />
  ) : (
    <Sparkles className={className} aria-hidden="true" />
  );
}

function TextFeatureIcon({ slot, className }: { slot: number; className: string }) {
  if (slot === 0) return <Cpu className={className} aria-hidden="true" />;
  if (slot === 1) return <Terminal className={className} aria-hidden="true" />;
  if (slot === 2) return <Database className={className} aria-hidden="true" />;
  return <Code2 className={className} aria-hidden="true" />;
}

function FeatureIcon({
  kind,
  index,
  className,
}: {
  kind: PublishedModelKind;
  index: number;
  className: string;
}) {
  const slot = index % 4;
  if (kind === 'audio') return <AudioFeatureIcon slot={slot} className={className} />;
  if (kind === 'video' || kind === 'image') {
    return <MediaFeatureIcon kind={kind} slot={slot} className={className} />;
  }
  return <TextFeatureIcon slot={slot} className={className} />;
}

function DarkFeatureCard({
  item,
  kind,
  idx,
  thumb,
  model,
}: {
  item: PublishedModel['highlights'][number];
  model: PublishedModel;
  kind: PublishedModelKind;
  idx: number;
  thumb: { url: string; alt: string } | null;
}) {
  if (kind === 'video' && thumb) {
    return (
      <div className="group relative min-h-64 overflow-hidden rounded-3xl bg-white/[0.05]">
        <img
          src={thumb.url}
          alt={thumb.alt}
          loading="lazy"
          className="absolute inset-0 size-full object-cover transition-transform duration-500 group-hover:scale-105"
        />
        <div className="relative flex min-h-64 flex-col justify-end bg-gradient-to-t from-obsidian via-obsidian/55 to-transparent p-6">
          <h3 className="font-heading text-lg font-bold text-white">{item.title}</h3>
          <p className="mt-1 text-xs leading-relaxed text-white/80">{item.description}</p>
          <ModelEvidence model={model} sourceId={item.sourceId} />
        </div>
      </div>
    );
  }
  if (kind === 'image' && thumb) {
    return (
      <div className="flex flex-col justify-between gap-4 rounded-3xl bg-white/[0.05] p-7 backdrop-blur-md">
        <div>
          <h3 className="font-heading text-lg font-bold text-white">{item.title}</h3>
          <p className="mt-2 text-sm leading-relaxed text-white/70">{item.description}</p>
          <ModelEvidence model={model} sourceId={item.sourceId} />
        </div>
        <div className="h-36 overflow-hidden rounded-2xl bg-obsidian">
          <img src={thumb.url} alt={thumb.alt} loading="lazy" className="size-full object-cover" />
        </div>
      </div>
    );
  }
  if (kind === 'audio') {
    return (
      <div className="space-y-3 rounded-3xl bg-white/[0.05] p-7 backdrop-blur-md">
        <FeatureIcon
          kind={kind}
          index={idx}
          className={cn(
            'size-6',
            idx % 2 === 0 ? 'text-secondary-fixed-dim' : 'text-tertiary-container',
          )}
        />
        <h3 className="font-heading text-lg font-bold text-white">{item.title}</h3>
        <p className="text-sm leading-relaxed text-white/70">{item.description}</p>
        <ModelEvidence model={model} sourceId={item.sourceId} />
      </div>
    );
  }
  return (
    <div className="flex items-start gap-5 rounded-3xl bg-white/[0.05] p-7 backdrop-blur-md">
      <div
        className={cn(
          'inline-flex size-11 shrink-0 items-center justify-center rounded-2xl',
          idx % 2 === 0
            ? 'bg-tertiary-container/15 text-tertiary-container'
            : 'bg-secondary-fixed-dim/15 text-secondary-fixed-dim',
        )}
      >
        <FeatureIcon kind={kind} index={idx} className="size-5" />
      </div>
      <div>
        <h3 className="font-heading text-base font-bold text-white">{item.title}</h3>
        <p className="mt-1.5 text-xs leading-relaxed text-white/70">{item.description}</p>
        <ModelEvidence model={model} sourceId={item.sourceId} />
      </div>
    </div>
  );
}

export function ModelEvidence({
  model,
  sourceId,
}: {
  model: PublishedModel;
  sourceId: string | null;
}) {
  if (!sourceId) return null;
  const fact = model.sources.facts.find((item) => item.id === sourceId);
  if (!fact) return null;
  return (
    <small className="mt-3 block text-current opacity-80">
      {fact.url ? (
        <a className="underline" href={fact.url}>
          {fact.title}
        </a>
      ) : (
        fact.title
      )}
    </small>
  );
}
function featureThumb(model: PublishedModel, id: string | null) {
  const sample = model.showcase.find((entry) => entry.id === id);
  if (!sample) return null;
  const key = sample.mediaType === 'image' ? sample.media : sample.poster;
  const asset = key ? sample.assets[key] : null;
  return asset ? { url: asset.url, alt: sample.alt || sample.title } : null;
}
export function ModelDarkActionBand({ model }: { model: PublishedModel }) {
  const { modelKind: kind, highlights: features } = model;
  const labels = useTranslations('modelSections');
  if (features.length === 0) return null;
  const isAudio = kind === 'audio';
  const visual = kind === 'image' || kind === 'video';
  return (
    <section
      className={cn(
        'relative overflow-hidden py-20 text-white',
        kind === 'text' && 'py-24',
        isAudio ? 'dark-band-audio' : 'dark-band-shader',
      )}
    >
      <div
        className={cn(
          'relative z-10 mx-auto max-w-[1240px] space-y-14 px-6',
          visual && 'space-y-16',
        )}
      >
        <div
          className={
            kind === 'video'
              ? 'flex flex-wrap items-end justify-between gap-4'
              : 'mx-auto max-w-2xl text-center'
          }
        >
          <h2 className="font-heading text-3xl font-black tracking-tight text-white sm:text-4xl">
            {labels('features')}
          </h2>
          {model.summary && (
            <p
              className={
                kind === 'video'
                  ? 'max-w-md text-xs leading-relaxed text-white/65 sm:text-sm'
                  : 'mt-3 text-sm leading-relaxed text-white/70 sm:text-base'
              }
            >
              {model.summary}
            </p>
          )}
        </div>

        <div
          className={cn(
            'grid gap-6',
            features.length === 1 ? 'mx-auto max-w-2xl grid-cols-1' : 'grid-cols-1 md:grid-cols-2',
          )}
        >
          {features.map((item, idx) => (
            <DarkFeatureCard
              key={item.title}
              item={item}
              kind={kind}
              idx={idx}
              model={model}
              thumb={featureThumb(model, item.showcaseId)}
            />
          ))}
        </div>
      </div>
    </section>
  );
}
