'use client';

import { Tabs } from '@base-ui/react/tabs';
import { type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { useTranslations } from '../../lib/i18n';
import { isSettingField, settingLabels } from './contract';
import { CopyText } from './copy-text';
import { useWorkspaceLabels } from './workspace-labels';

export function ViewSwitch({
  busy,
  input = false,
  video = false,
  light = false,
  json,
  onChange,
}: {
  busy: boolean;
  input?: boolean;
  video?: boolean;
  light?: boolean;
  json: boolean;
  onChange: (value: boolean) => void;
}) {
  const labels = useWorkspaceLabels();
  const pale = input || light;
  return (
    <div
      className={cn(
        'inline-flex shrink-0 items-center rounded-full p-1',
        pale ? 'bg-surface-container' : 'bg-white/[0.07]',
      )}
    >
      {[false, true].map((value) => (
        <button
          type="button"
          key={String(value)}
          disabled={value && busy}
          aria-pressed={json === value}
          aria-label={value ? labels(input ? 'inputJson' : 'outputJson') : undefined}
          onClick={() => onChange(value)}
          className={cn(
            'rounded-full px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50',
            pale
              ? 'text-on-surface-variant hover:text-foreground'
              : 'text-white/65 hover:text-white',
            json === value &&
              (pale
                ? 'bg-card font-semibold text-foreground shadow-xs'
                : 'bg-white/15 font-semibold text-white'),
            video && json === value && 'bg-white text-obsidian',
          )}
        >
          {value ? 'JSON' : labels(input ? 'form' : 'preview')}
        </button>
      ))}
    </div>
  );
}

export function JsonPreview({ value, light }: { value: object; light: boolean }) {
  const source = JSON.stringify(value, null, 2);
  return (
    <div
      className={cn(
        'flex max-h-[36rem] min-h-0 min-w-0 flex-1 flex-col rounded-2xl p-4 lg:max-h-none lg:basis-0',
        light
          ? 'bg-surface-low'
          : 'bg-white/[0.06] [&_button]:text-white/80 [&_button]:hover:bg-white/15',
      )}
    >
      <div className="mb-2 flex shrink-0 items-center justify-between gap-2 font-mono-tabular text-xs">
        JSON <CopyText text={source} />
      </div>
      <pre
        dir="ltr"
        tabIndex={0}
        className="min-h-0 overflow-auto font-mono-tabular text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere focus-visible:outline-2"
      >
        {source}
      </pre>
    </div>
  );
}

export interface WorkspaceInput {
  model: string;
  operation?: string;
  prompt?: string;
  settings: Record<string, unknown>;
  files?: { name: string; type: string; size: number }[];
}

function Parameters({ input, light }: { input: WorkspaceInput; light: boolean }) {
  const t = useTranslations('playground');
  function fieldName(name: string) {
    if (isSettingField(name)) return t(settingLabels[name]);
    if (name === 'model' || name === 'operation') return t(name);
    return name;
  }
  const fields: Record<string, unknown> = {
    model: input.model,
    operation: input.operation,
    ...input.settings,
  };
  return (
    <dl className="space-y-2 text-xs">
      {Object.entries(fields).map(
        ([name, value]) =>
          value !== undefined &&
          value !== '' && (
            <div
              key={name}
              className={cn(
                'flex flex-wrap justify-between gap-3 rounded-xl p-4',
                light ? 'bg-surface-low' : 'bg-white/[0.06]',
              )}
            >
              <dt className="font-semibold">{fieldName(name)}</dt>
              <dd className="min-w-0 font-mono-tabular whitespace-pre-wrap wrap-anywhere">
                <bdi>{typeof value === 'string' ? value : JSON.stringify(value)}</bdi>
              </dd>
            </div>
          ),
      )}
    </dl>
  );
}

export function WorkspaceResults({
  tab,
  busy,
  onTab,
  light = false,
  history,
  video = false,
  input,
  output,
  children,
}: {
  tab: string;
  busy: boolean;
  onTab: (tab: string) => void;
  light?: boolean;
  history: ReactNode;
  video?: boolean;
  input: () => WorkspaceInput;
  output: () => object;
  children: ReactNode;
}) {
  const labels = useWorkspaceLabels();
  const json = tab === 'output-json' && !busy;
  const selected = busy || json ? 'generations' : tab;
  const panel = 'min-h-0 min-w-0 flex-1 overflow-y-auto [scrollbar-width:thin]';
  return (
    <Tabs.Root
      value={selected}
      onValueChange={onTab}
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-4"
    >
      <div className="flex min-w-0 shrink-0 flex-wrap items-center justify-between gap-2">
        <Tabs.List
          aria-label={labels('results')}
          className={cn(
            'inline-flex max-w-full items-center gap-1 overflow-x-auto rounded-full p-1 [scrollbar-width:thin] max-sm:grid max-sm:w-full max-sm:grid-cols-3 max-sm:items-stretch max-sm:rounded-3xl',
            light ? 'bg-surface-container' : 'bg-white/[0.06]',
            video && 'gap-1.5 bg-transparent p-0',
          )}
        >
          {(
            [
              ['generations', 'results'],
              ['history', 'history'],
              ['parameters', 'details'],
            ] as const
          ).map(([value, key]) => (
            <Tabs.Tab
              key={value}
              value={value}
              disabled={busy && value !== 'generations'}
              className={cn(
                'shrink-0 rounded-full px-3.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors max-sm:min-w-0 max-sm:px-1 max-sm:text-[11px] max-sm:wrap-anywhere max-sm:whitespace-normal focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring data-active:font-semibold',
                light
                  ? 'text-on-surface-variant hover:text-foreground data-active:bg-primary data-active:text-primary-foreground'
                  : 'text-white/65 hover:text-white data-active:bg-white data-active:text-obsidian',
                video && 'data-active:bg-white/15 data-active:text-white',
              )}
            >
              {labels(key)}
            </Tabs.Tab>
          ))}
        </Tabs.List>
        {selected === 'generations' && (
          <ViewSwitch
            busy={busy}
            light={light}
            video={video}
            json={json}
            onChange={(value) => onTab(value ? 'output-json' : 'generations')}
          />
        )}
      </div>
      <Tabs.Panel value="generations" className={cn(panel, 'flex flex-col')}>
        {json ? <JsonPreview value={output()} light={light} /> : children}
      </Tabs.Panel>
      <Tabs.Panel value="history" className={panel}>
        {history}
      </Tabs.Panel>
      <Tabs.Panel value="parameters" className={panel}>
        {tab === 'parameters' && <Parameters light={light} input={input()} />}
      </Tabs.Panel>
    </Tabs.Root>
  );
}
