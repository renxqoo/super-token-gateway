'use client';

import { cn } from '../../../lib/cn';
import { useTranslations } from '../../../lib/i18n';
import { modelCapabilityScopeLabels, type getModelCapabilities } from './model-capability-data';

type CapabilityEntries = ReturnType<typeof getModelCapabilities>;

export function ModelCapabilityPanel({
  entries,
  className,
}: {
  entries: CapabilityEntries;
  className?: string;
}) {
  const labels = useTranslations('catalog');
  return (
    <div className={cn('@container space-y-5 text-start', className)}>
      {(['output', 'input', 'features'] as const).map((group) => {
        const items = entries.filter((entry) => entry.group === group);
        if (items.length === 0) return null;
        const title = labels(modelCapabilityScopeLabels[group]);
        const tasks = items.filter((entry) => entry.scope === 'tasks');
        return (
          <section key={group} aria-label={title}>
            <h3 className="mb-2 text-xs font-medium text-muted-foreground uppercase">{title}</h3>
            <CapabilityList
              label={title}
              entries={
                group === 'output' ? items.filter((entry) => entry.scope === 'output') : items
              }
            />
            {group === 'output' && tasks.length > 0 && (
              <div className="mt-4">
                <h4 className="mb-2 text-xs font-medium text-muted-foreground">
                  {labels('publishedFilters.task')}
                </h4>
                <CapabilityList label={labels('publishedFilters.task')} entries={tasks} />
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

function CapabilityList({
  entries,
  label: groupLabel,
}: {
  entries: CapabilityEntries;
  label: string;
}) {
  const messages = useTranslations();
  const overview = useTranslations('modelDetail.overview');
  if (entries.length === 0) return null;
  return (
    <ul
      aria-label={groupLabel}
      className="grid grid-cols-1 gap-x-5 gap-y-2.5 @min-[17.5rem]:grid-cols-2"
    >
      {entries.map((entry) => {
        const label = messages(entry.label);
        return (
          <li
            key={entry.id}
            title={`${label} · ${overview('supported')}`}
            className="flex min-w-0 items-start gap-2 rounded-md border border-border/60 bg-muted/50 px-2 py-1.5 text-sm leading-5 font-medium text-foreground wrap-anywhere"
          >
            <entry.icon className="mt-0.5 size-5 shrink-0" strokeWidth={1.6} aria-hidden="true" />
            <span>{label}</span>
          </li>
        );
      })}
    </ul>
  );
}
