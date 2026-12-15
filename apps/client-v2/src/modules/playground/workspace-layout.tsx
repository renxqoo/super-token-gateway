'use client';

import { ChevronDown, Maximize2, Minimize2, Sparkles } from 'lucide-react';
import { useContext, useId, useState, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { useTranslations } from '../../lib/i18n';
import type { MediaKind, PlaygroundModel } from './contract';
import { control, labelStyle } from './fields';
import { CreationStyle } from './creation-style';
import { useWorkspaceLabels } from './workspace-labels';
import { JsonPreview, ViewSwitch } from './workspace-views';

const heights = {
  text: 'lg:min-h-[752px]',
  image: 'lg:min-h-[668px]',
  video: 'lg:min-h-[666px]',
  audio: 'lg:min-h-[658px]',
};

export function TextWorkspaceLoading() {
  const t = useTranslations('playground');
  return (
    <div className="rounded-3xl bg-card p-4 ambient-shadow sm:p-6 lg:p-8">
      <p
        role="status"
        className={cn(
          'grid min-h-[49rem] place-items-center text-sm text-muted-foreground',
          heights.text,
        )}
      >
        {t('historyLoading')}
      </p>
    </div>
  );
}

const resultStyles = {
  image: 'text-foreground',
  audio: 'rounded-2xl bg-[#0c0f10] dark:bg-surface-dim p-4 text-white [color-scheme:dark] sm:p-6',
  video: 'rounded-2xl bg-[#0c0f10] dark:bg-surface-dim p-4 text-white [color-scheme:dark] sm:p-5',
  text: 'rounded-2xl bg-obsidian p-4 text-white [color-scheme:dark] sm:p-5',
};
function layoutTools(visible: boolean, expanded: boolean, collapsed: boolean) {
  return visible || expanded || collapsed
    ? ''
    : '[&_button]:opacity-0 hover:[&_button]:opacity-100 focus-within:[&_button]:opacity-100';
}
export function PlaygroundLayout({
  configuration,
  children,
  kind,
  input,
  busy,
}: {
  configuration: ReactNode;
  children: ReactNode;
  kind: MediaKind | 'text';
  input: () => object;
  busy: boolean;
}) {
  const labels = useWorkspaceLabels();
  const id = useId();
  const [collapsed, setCollapsed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [showJson, setJson] = useState(false);
  const json = showJson && !busy;
  return (
    <section
      className={cn(
        'grid min-w-0 gap-6 rounded-3xl bg-card p-4 text-foreground ambient-shadow sm:p-6 lg:grid-cols-12 lg:gap-8 lg:p-8',
        kind === 'image' && 'ambient-shadow-lg',
      )}
    >
      <div
        className={cn(
          'flex min-w-0 flex-col',
          collapsed ? 'lg:col-span-12' : 'lg:col-span-5',
          !collapsed && (expanded ? 'lg:min-h-[900px]' : heights[kind]),
        )}
      >
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <div
            className={cn(
              'flex min-w-0 items-center gap-1',
              layoutTools(kind === 'text', expanded, collapsed),
            )}
          >
            <h2
              className={cn(
                'min-w-0 font-heading font-bold tracking-tight wrap-anywhere',
                kind === 'image' ? 'text-sm tracking-normal' : 'text-base',
              )}
            >
              {labels('input')}
            </h2>
            <LayoutActions
              id={id}
              collapsed={collapsed}
              expanded={expanded}
              onCollapse={() => setCollapsed(!collapsed)}
              onExpand={() => {
                setExpanded(!expanded);
                setCollapsed(false);
              }}
            />
          </div>
          {!collapsed && <ViewSwitch busy={busy} json={json} onChange={setJson} input />}
        </div>
        <div
          id={id}
          hidden={collapsed}
          className={cn(
            'min-w-0 flex-1 flex-col',
            collapsed ? 'hidden' : 'flex',
            kind === 'text' ? 'mt-6' : 'mt-5',
          )}
        >
          <div hidden={json} className={cn('min-w-0 flex-1 flex-col', json ? 'hidden' : 'flex')}>
            {configuration}
          </div>
          {json && <JsonPreview value={input()} light />}
        </div>
      </div>
      <section
        aria-label={labels('results')}
        hidden={collapsed}
        className={cn(
          'min-h-[400px] min-w-0 flex-col lg:col-span-7 lg:h-0 lg:min-h-full',
          collapsed ? 'hidden' : 'flex',
          resultStyles[kind],
        )}
      >
        {children}
      </section>
    </section>
  );
}

function LayoutActions({
  id,
  collapsed,
  expanded,
  onCollapse,
  onExpand,
}: {
  id: string;
  collapsed: boolean;
  expanded: boolean;
  onCollapse: () => void;
  onExpand: () => void;
}) {
  const t = useTranslations('playground');
  const tool =
    'grid size-7 shrink-0 place-items-center rounded-full text-on-surface-variant hover:bg-surface-low focus-visible:outline-2 focus-visible:outline-ring';

  return (
    <>
      <button
        type="button"
        aria-controls={id}
        aria-expanded={!collapsed}
        aria-label={t(collapsed ? 'openWorkspace' : 'collapseWorkspace')}
        title={t(collapsed ? 'openWorkspace' : 'collapseWorkspace')}
        className={tool}
        onClick={onCollapse}
      >
        <ChevronDown className={cn('size-3.5', collapsed && '-rotate-90')} aria-hidden />
      </button>
      <button
        type="button"
        className={cn(tool, 'hidden lg:grid')}
        aria-pressed={expanded}
        aria-label={t(expanded ? 'restoreWorkspace' : 'expandWorkspace')}
        title={t(expanded ? 'restoreWorkspace' : 'expandWorkspace')}
        onClick={onExpand}
      >
        {expanded ? (
          <Minimize2 className="size-3.5" aria-hidden />
        ) : (
          <Maximize2 className="size-3.5" aria-hidden />
        )}
      </button>
    </>
  );
}

export function PlaygroundConfiguration({
  title,
  model,
  modelControl,
  children,
}: {
  title: string;
  model: PlaygroundModel;
  modelControl?: ReactNode;
  children: ReactNode;
}) {
  const t = useTranslations('playground');
  const creationMessages = useTranslations();
  const creation = useContext(CreationStyle);
  return (
    <div
      role={creation ? 'region' : undefined}
      aria-label={creation ? creationMessages('creation.configuration') : undefined}
      className={cn(
        'min-h-0 flex-1 space-y-5 md:overflow-y-auto md:[scrollbar-width:thin]',
        creation ? 'space-y-4 pb-5 md:overflow-visible' : 'flex flex-col space-y-0 gap-5 pb-5',
      )}
    >
      {!creation && <h3 className="sr-only">{title}</h3>}
      {(creation || modelControl) && (
        <div className="space-y-3">
          {modelControl ?? (
            <div className="space-y-1.5">
              <p className={labelStyle}>{t('model')}</p>
              <div className={cn(control, 'flex min-h-10 items-center gap-2.5')}>
                {model.logo ? (
                  <img src={model.logo} alt="" className="size-4 object-contain" />
                ) : (
                  <Sparkles aria-hidden className="size-4 text-brand-teal" />
                )}
                <span className="min-w-0 truncate font-medium" title={model.name}>
                  {model.name}
                </span>
              </div>
            </div>
          )}
        </div>
      )}
      {children}
    </div>
  );
}
