'use client';

import { ModelCapabilities } from '../capabilities/model-capabilities';
import { getModelCapabilities } from '../capabilities/model-capability-data';
import {
  formatLocalizedCompact,
  formatLocalizedInteger,
  useFormattingLocale,
  useTranslations,
} from '../../../lib/i18n';
import { Link } from '../../../lib/navigation';
import type { ModelPricingModel } from '../public-model-pricing-contract';

export interface PricingColumns {
  provider: boolean;
  context: boolean;
  maxOutput: boolean;
  capabilities: boolean;
}

export function PricingModelIdentity({
  model,
  publicName,
}: {
  model: ModelPricingModel;
  publicName?: string;
}) {
  const logo = model.developerLogo ?? model.logo;
  const monogram = (model.developer || model.name).trim().charAt(0).toUpperCase() || 'A';
  const title =
    publicName && publicName !== model.name ? `${model.name} · ${publicName}` : model.name;
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      {logo ? (
        <img
          src={logo.url}
          alt=""
          width={24}
          height={24}
          loading="lazy"
          decoding="async"
          className="size-6 shrink-0 rounded-full object-contain"
        />
      ) : (
        <span
          aria-hidden="true"
          className="font-mono-tabular inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-surface-container text-[11px] font-bold text-on-surface-variant"
        >
          {monogram}
        </span>
      )}
      {model.slug ? (
        <Link
          href={`/models/${model.slug}`}
          prefetch={false}
          title={title}
          className="block min-w-0 truncate rounded-sm text-[15px] font-medium leading-7 text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring"
        >
          {model.name}
        </Link>
      ) : (
        <bdi
          title={title}
          className="block min-w-0 truncate text-[15px] font-medium leading-7 text-foreground"
        >
          {model.name}
        </bdi>
      )}
    </div>
  );
}

export function PricingModelFacts({
  model,
  columns,
}: {
  model: ModelPricingModel;
  columns: PricingColumns;
}) {
  const locale = useFormattingLocale();
  const labels = useTranslations('modelDetail');
  const hasCapabilities = getModelCapabilities(model).some((entry) => entry.published);
  return (
    <>
      {columns.provider && (
        <td className="text-center">
          <div className="flex items-center justify-center gap-2">
            {model.developerLogo && (
              <img
                src={model.developerLogo.url}
                alt=""
                width={20}
                height={20}
                loading="lazy"
                decoding="async"
                className="size-5 shrink-0 rounded-full object-contain"
              />
            )}
            <span className="max-w-28 truncate" title={model.developer}>
              {model.developer || '—'}
            </span>
          </div>
        </td>
      )}
      {columns.context && (
        <td className="text-center tabular-nums">
          <span
            title={
              model.contextWindowTokens == null
                ? '/'
                : labels('tokenCount', {
                    value: formatLocalizedInteger(model.contextWindowTokens, locale),
                  })
            }
          >
            {model.contextWindowTokens == null
              ? '/'
              : formatLocalizedCompact(model.contextWindowTokens, locale)}
          </span>
        </td>
      )}
      {columns.maxOutput && (
        <td className="text-center tabular-nums whitespace-normal">
          {model.maxOutputTokens == null
            ? '/'
            : labels('tokenCount', {
                value: formatLocalizedInteger(model.maxOutputTokens, locale),
              })}
        </td>
      )}
      {columns.capabilities && (
        <td>
          <div className="flex items-center justify-center">
            {hasCapabilities ? (
              <ModelCapabilities model={model} name={model.name} className="flex-wrap" />
            ) : (
              '/'
            )}
          </div>
        </td>
      )}
    </>
  );
}
