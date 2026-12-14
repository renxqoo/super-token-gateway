'use client';

import { Fragment } from 'react';
import { cn } from '../../../lib/cn';
import { useFormattingLocale, useTranslations } from '../../../lib/i18n';
import {
  getModelCapabilities,
  summarizeModelCapabilities,
  modelCapabilityScopeLabels,
  type ModelCapabilityFacts,
  type ModelCapabilityScope,
} from './model-capability-data';
import { ModelCapabilitiesPopover } from './model-capabilities-popover';
import { ModelCapabilityPanel } from './model-capability-panel';

export interface ModelCapabilitiesProps {
  model: ModelCapabilityFacts;
  name?: string;
  variant?: 'compact' | 'inline' | 'panel';
  scope?: ModelCapabilityScope;
  inlineStyle?: 'text' | 'badges' | 'stacked';
  separator?: string;
  emptyBehavior?: 'placeholder' | 'hidden';
  showLabel?: boolean;
  className?: string;
}

export function ModelCapabilities({
  model,
  name,
  variant = 'compact',
  scope,
  inlineStyle = 'text',
  separator = ' · ',
  emptyBehavior = 'placeholder',
  showLabel = false,
  className,
}: ModelCapabilitiesProps) {
  const labels = useTranslations('catalog');
  const overview = useTranslations('modelDetail.overview');
  const messages = useTranslations();
  const format = new Intl.NumberFormat(useFormattingLocale());
  const entries = getModelCapabilities(model, scope);
  const published = entries.filter((entry) => entry.published);
  if (published.length === 0)
    return emptyBehavior === 'hidden' ? null : <span className={className}>/</span>;
  if (variant === 'panel')
    return <ModelCapabilityPanel entries={published} className={className} />;
  if (variant === 'inline')
    return (
      <InlineCapabilities
        published={published}
        scope={scope}
        inlineStyle={inlineStyle}
        separator={separator}
        showLabel={showLabel}
        className={className}
      />
    );
  const summary = summarizeModelCapabilities(published);
  const visible = summary.slice(0, 4);
  const capabilityTitle = `${labels('publishedFilters.capability')}${name ? ` · ${name}` : ''}`;
  const overflow =
    summary.length > visible.length ? `+${format.format(summary.length - visible.length)}` : '';
  return (
    <ModelCapabilitiesPopover
      title={capabilityTitle}
      triggerLabel={overflow ? `${capabilityTitle} ${overflow}` : capabilityTitle}
      className={className}
      panel={<ModelCapabilities model={model} variant="panel" scope={scope} />}
    >
      {visible.map((item) => {
        const title = item.entries
          .map(
            (entry) =>
              `${labels(modelCapabilityScopeLabels[entry.scope])} · ${messages(entry.label)}`,
          )
          .join(' / ');
        const label = item.entries.length === 1 ? messages(item.entries[0].label) : title;
        return (
          <span
            key={item.entries[0].id}
            role="img"
            aria-label={`${label} · ${overview('supported')}`}
            title={title}
          >
            <item.icon className="size-3.5 shrink-0" strokeWidth={1.6} aria-hidden="true" />
          </span>
        );
      })}
      {overflow && (
        <span className="text-[10px] tabular-nums" dir="ltr">
          {overflow}
        </span>
      )}
    </ModelCapabilitiesPopover>
  );
}

function InlineCapabilities({
  published,
  scope,
  inlineStyle,
  separator,
  showLabel,
  className,
}: Pick<
  ModelCapabilitiesProps,
  'scope' | 'inlineStyle' | 'separator' | 'showLabel' | 'className'
> & {
  published: ReturnType<typeof getModelCapabilities>;
}) {
  const labels = useTranslations('catalog');
  const messages = useTranslations();
  if (inlineStyle === 'badges')
    return (
      <span className={cn('contents', className)}>
        {published.map((entry) => (
          <span
            key={entry.id}
            className="rounded-md border border-border px-2.5 py-0.5 text-xs text-on-surface-variant"
          >
            {messages(entry.label)}
          </span>
        ))}
      </span>
    );
  return (
    <span className={className}>
      {showLabel && scope && `${labels(modelCapabilityScopeLabels[scope])}: `}
      {inlineStyle === 'stacked' && (
        <span aria-hidden="true" className="mb-2 flex justify-center gap-3">
          {published.map((entry) => (
            <entry.icon key={entry.id} className="size-5" strokeWidth={1.6} />
          ))}
        </span>
      )}
      {published.map((entry, index) => (
        <Fragment key={entry.id}>
          {index > 0 && separator}
          {messages(entry.label)}
        </Fragment>
      ))}
    </span>
  );
}
