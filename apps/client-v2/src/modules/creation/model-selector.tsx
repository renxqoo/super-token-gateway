'use client';

import { Select } from '@base-ui/react/select';
import { Check, ChevronDown } from 'lucide-react';
import { useContext, useId } from 'react';
import { OverlayContainer } from '../../components/ui/overlay-container';
import { formatMicroCreditsPlain, formatQuoteUsd } from '../../lib/credits';
import { useStudioLabels } from '../playground';
import { useFormattingLocale, useTranslations } from '../../lib/i18n';
import type { CreationModel } from './contract';
import { ModelBadges, ModelInformation, ModelMark } from './model-identity';

export function ModelSelector({
  models,
  total,
  selected,
  disabled,
  onSelect,
}: {
  total?: number;
  models: readonly CreationModel[];
  selected: CreationModel | null;
  disabled: boolean;
  onSelect: (slug: string) => void;
}) {
  const locale = useFormattingLocale();
  const t = useTranslations('playground');
  const catalog = useTranslations('catalog');
  const container = useContext(OverlayContainer);
  const choices =
    selected && !models.some(({ slug }) => slug === selected.slug) ? [selected, ...models] : models;
  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
        <span className="font-mono-tabular text-[10.5px] uppercase tracking-wider text-on-surface-variant">
          {t('model')}
        </span>
        {selected && <ModelInformation summary={selected.summary} />}
        {total !== undefined && total > 0 && (
          <span className="ms-auto text-xs font-medium text-brand-secondary">
            {new Intl.NumberFormat(locale).format(total)} {catalog('models')}
          </span>
        )}
      </div>
      <Select.Root
        value={selected?.slug ?? null}
        disabled={disabled || choices.length === 0}
        items={choices.map(({ slug, name }) => ({ value: slug, label: name }))}
        onValueChange={(next) => {
          if (!disabled && next && next !== selected?.slug) onSelect(next);
        }}
      >
        <ModelSelectorTrigger selected={selected} label={t('model')} empty={catalog('noMatches')} />
        <Select.Portal container={container}>
          <Select.Positioner
            sideOffset={6}
            align="start"
            alignItemWithTrigger={false}
            collisionPadding={8}
            className="z-110"
          >
            <Select.Popup className="max-h-(--available-height) w-[min(768px,calc(100vw-24px))] max-w-(--available-width) overflow-y-auto rounded-2xl bg-popover p-2 text-popover-foreground shadow-popover outline-none">
              <Select.List className="columns-1 gap-1.5 sm:columns-2 lg:columns-3">
                {choices.map((model) => (
                  <ModelOption key={model.slug} model={model} />
                ))}
              </Select.List>
            </Select.Popup>
          </Select.Positioner>
        </Select.Portal>
      </Select.Root>
    </div>
  );
}

function ModelSelectorTrigger({
  selected,
  label,
  empty,
}: {
  selected: CreationModel | null;
  label: string;
  empty: string;
}) {
  return (
    <Select.Trigger
      aria-label={label}
      title={selected?.name}
      className="flex min-h-[70px] w-full min-w-0 items-center gap-3 rounded-2xl bg-surface-low p-3.5 text-start text-sm font-medium text-foreground transition-colors hover:bg-surface-container focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-45"
    >
      {selected && <ModelMark model={selected} large />}
      <span className="grid min-w-0 flex-1 gap-0.5">
        <Select.Value placeholder={empty} className="truncate text-sm font-bold" />
        {selected && (
          <span className="truncate text-xs text-on-surface-variant">
            {[selected.developer, selected.summary].filter(Boolean).join(' · ')}
          </span>
        )}
      </span>
      {selected?.price && <ModelPrice price={selected.price} />}
      <Select.Icon className="shrink-0 text-on-surface-variant">
        <ChevronDown aria-hidden className="size-4" />
      </Select.Icon>
    </Select.Trigger>
  );
}

function ModelOption({ model }: { model: CreationModel }) {
  const description = useId();
  return (
    <Select.Item
      value={model.slug}
      label={model.name}
      aria-label={model.name}
      title={model.name}
      aria-describedby={model.summary ? description : undefined}
      className="mb-1 flex min-h-10 min-w-0 break-inside-avoid cursor-pointer items-center gap-2.5 rounded-xl px-3 py-1.5 text-sm outline-none last:mb-0 data-highlighted:bg-surface-low data-selected:bg-surface-container data-selected:font-semibold"
    >
      <ModelMark model={model} />
      <Select.ItemText className="min-w-0 truncate">{model.name}</Select.ItemText>
      <ModelBadges badges={model.badges} />
      <ModelInformation summary={model.summary} />
      <Select.ItemIndicator className="ms-auto shrink-0 text-brand-teal">
        <Check aria-hidden className="size-4" />
      </Select.ItemIndicator>
      {model.summary && (
        <span id={description} className="sr-only">
          {model.summary}
        </span>
      )}
    </Select.Item>
  );
}

function ModelPrice({ price }: { price: NonNullable<CreationModel['price']> }) {
  const locale = useFormattingLocale();
  const labels = useStudioLabels();
  const t = useTranslations('cmsModel');
  const unit = {
    image: t('unitImage', { count: 1 }),
    second: t('unitSecond'),
    million_tokens: '1M',
  }[price.unit];
  return (
    <span className="grid max-w-[40%] justify-items-end gap-1 text-end font-mono-tabular text-[11.5px] wrap-anywhere">
      <bdi>
        {formatQuoteUsd(formatMicroCreditsPlain(price.micro), locale)} / {unit}
      </bdi>
      {price.unit === 'million_tokens' && (
        <span className="text-[10px] text-on-surface-variant">{labels('input')}</span>
      )}
      {price.discount !== null && price.discount > 0 && (
        <bdi className="rounded-full bg-savings-surface px-1.5 py-0.5 text-[10.5px] font-bold text-savings-foreground">
          {new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 }).format(
            -price.discount,
          )}
        </bdi>
      )}
    </span>
  );
}
