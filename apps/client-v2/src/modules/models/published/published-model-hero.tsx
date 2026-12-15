import { getDocumentationHref } from '../../../lib/documentation';
import type { ReactNode } from 'react';
import type { getTranslations } from 'next-intl/server';
import { useTranslations } from '../../../lib/i18n';
import { creationHref } from '../../creation';
import { Link } from '../../../lib/navigation';
import { cn } from '../../../lib/cn';
import type {
  PublishedModel,
  PublishedModelCard,
  PublishedModelKind,
} from '../published-model-contract';
import { PublishedModelActions } from './published-model-actions';

type Translator = Awaited<ReturnType<typeof getTranslations>>;

const categoryMessage = {
  text: 'categoryText',
  image: 'categoryImage',
  video: 'categoryVideo',
  audio: 'categoryAudio',
  embedding: 'categoryEmbedding',
} as const;

function renderHeroTitle(name: string, kind: PublishedModelKind) {
  if (kind !== 'image') return name;
  const parts = name.trim().split(/\s+/);
  if (parts.length < 2) return name;
  const lead = parts.slice(0, -1).join(' ');
  const tail = parts.at(-1);
  return (
    <>
      {lead}{' '}
      <span className="bg-gradient-to-r from-tertiary-container via-tertiary-container to-secondary-fixed-dim bg-clip-text text-transparent">
        {tail}
      </span>
    </>
  );
}

function HeroVariantPills({
  model,
  variants,
}: {
  model: PublishedModel;
  variants: readonly PublishedModelCard[];
}) {
  if (variants.length === 0) return null;
  return (
    <div className="mt-5 flex flex-wrap items-center gap-2">
      <span className="rounded-full bg-white px-4 py-1.5 text-xs font-semibold text-obsidian shadow-sm">
        {model.name}
      </span>
      {variants.slice(0, 3).map((variant) => (
        <Link
          key={variant.id}
          href={`/models/${variant.slug}`}
          className="rounded-full bg-white/10 px-4 py-1.5 text-xs font-medium text-white/85 backdrop-blur-md transition-colors hover:bg-white/20 hover:text-white"
        >
          {variant.name}
        </Link>
      ))}
    </div>
  );
}

function heroBadgeTone(kind: PublishedModelKind) {
  if (kind === 'audio') return 'bg-secondary-fixed-dim/20 text-secondary-fixed-dim';
  if (kind === 'video') return 'bg-white/10 text-secondary-fixed-dim';
  if (kind === 'image') return 'bg-white/10 text-white';
  return 'bg-white/10 text-tertiary-container';
}

function heroHeadingSize(kind: PublishedModelKind) {
  if (kind === 'video') return 'text-4xl leading-[1.06] font-black sm:text-5xl';
  if (kind === 'audio') return 'text-4xl leading-[1.04] font-extrabold sm:text-5xl lg:text-[56px]';
  return 'text-4xl leading-[1.05] font-black sm:text-5xl lg:text-[56px]';
}

function HeroBadge({
  model,
  kind,
  category,
}: {
  model: PublishedModel;
  kind: PublishedModelKind;
  category: string;
}) {
  const logo = model.logo ?? model.developerLogo;
  return (
    <div
      className={cn(
        'inline-flex w-fit max-w-full items-center gap-2 rounded-full px-3 py-1 text-xs font-semibold backdrop-blur-md',
        heroBadgeTone(kind),
      )}
    >
      {logo ? (
        <img
          src={logo.url}
          alt={logo.alt}
          width={16}
          height={16}
          className="size-4 shrink-0 rounded object-contain"
        />
      ) : (
        <span
          aria-hidden="true"
          className={cn(
            'size-2 shrink-0 rounded-full',
            kind === 'audio' ? 'bg-secondary-fixed-dim' : 'bg-tertiary-container',
          )}
        />
      )}
      <span className="wrap-anywhere">{model.developer}</span>
      {kind !== 'image' && kind !== 'audio' && (
        <>
          <span aria-hidden="true">·</span>
          <span>{category}</span>
        </>
      )}
    </div>
  );
}

export function ModelDetailHero({
  model,
  modelId,
  kind,
  locale,
  formattingLocale,
  catalogHref,
  price,
  specs,
  variants = [],
  hasTrial,
  hasGuide,
  t,
  reference,
  pending = false,
}: {
  model: PublishedModel;
  modelId: string;
  kind: PublishedModelKind;
  locale: string;
  formattingLocale: string;
  catalogHref?: string;
  price: ReactNode;
  specs?: ReactNode;
  variants?: readonly PublishedModelCard[];
  hasTrial: boolean;
  hasGuide: boolean;
  t: Translator;
  reference: Translator;
  pending?: boolean;
}) {
  const category = model.category.name ?? reference(categoryMessage[kind]);
  const { primaryAction, secondaryAction } = detailActions({
    model,
    hasTrial,
    hasGuide,
    t,
    reference,
    pending,
    locale,
  });
  const labels = useTranslations('modelSections');
  let ecosystemAction;
  if (kind === 'image' || kind === 'video') {
    ecosystemAction = {
      href: creationHref({ kind, model: model.slug }),
      label: `${labels('creativeHub')} ↗`,
    };
  } else if (kind === 'text') {
    ecosystemAction = { href: '/coding-agents', label: `${labels('codingAgents')} ↗` };
  }

  return (
    <PublishedModelActions
      model={{ modelId }}
      locale={locale}
      kind={kind}
      catalogHref={catalogHref}
      category={category}
      developer={model.developer}
      modelName={model.name}
      price={price}
      badge={<HeroBadge model={model} kind={kind} category={category} />}
      heading={
        <div
          className={cn(
            'min-w-0 font-heading tracking-tight wrap-anywhere text-white',
            heroHeadingSize(kind),
          )}
        >
          <h1 className="inline">
            {renderHeroTitle(model.name, kind)}
            {!/\bAPI$/i.test(model.name) && (
              <span className={kind === 'image' ? 'text-secondary-fixed-dim' : undefined}>
                {' '}
                API
              </span>
            )}
          </h1>
        </div>
      }
      summary={<p>{model.heroIntro ?? model.summary}</p>}
      variants={<HeroVariantPills model={model} variants={variants} />}
      primaryAction={primaryAction}
      action={secondaryAction?.href !== primaryAction.href ? secondaryAction : undefined}
      ecosystemAction={ecosystemAction}
      metadata={
        model.releaseDate && (
          <time dateTime={model.releaseDate}>
            {new Intl.DateTimeFormat(formattingLocale, {
              dateStyle: 'medium',
              timeZone: 'UTC',
            }).format(new Date(model.releaseDate))}
          </time>
        )
      }
    >
      {specs}
    </PublishedModelActions>
  );
}

function primaryActionFor(model: PublishedModel, trialLabel?: string) {
  const primary = model.primaryCta;
  if (primary?.url) return { href: primary.url, label: primary.label };
  return trialLabel ? { href: '#studio', label: primary?.label ?? trialLabel } : null;
}

export function landingActions(
  model: PublishedModel,
  locale: string,
  {
    trialLabel,
    documentationLabel,
  }: { trialLabel: string | undefined; documentationLabel: string },
) {
  const trial = primaryActionFor(model, trialLabel);
  const secondary = model.secondaryCta;
  const hasDocs = [
    model.integrationGuide,
    model.requestExamples.length,
    trialLabel,
    secondary,
  ].some(Boolean);
  const href =
    secondary?.url ?? model.documentationUrl ?? (hasDocs ? getDocumentationHref(locale) : null);
  const docs =
    href && href !== trial?.href ? { href, label: secondary?.label ?? documentationLabel } : null;
  return { trial, docs };
}

function detailActions({
  model,
  locale,
  hasTrial,
  hasGuide,
  t,
  reference,
  pending,
}: {
  model: PublishedModel;
  hasTrial: boolean;
  hasGuide: boolean;
  t: Translator;
  reference: Translator;
  pending: boolean;
  locale: string;
}) {
  const overview = { href: '#overview', label: t('overview.specifications') };
  if (pending) return { primaryAction: overview, secondaryAction: overview };
  const examples =
    model.showcase.length > 0 ? { href: '#examples', label: reference('examples') } : null;
  const integration = hasGuide ? { href: '#integration', label: t('apiAccess') } : null;
  const { trial, docs } = landingActions(model, locale, {
    trialLabel: hasTrial ? t('tryModel') : undefined,
    documentationLabel: reference('readDocs'),
  });
  const primaryAction = trial ?? examples ?? integration ?? docs ?? overview;
  const secondaryAction =
    docs ?? (primaryAction === integration ? overview : (integration ?? overview));
  return { primaryAction, secondaryAction };
}
