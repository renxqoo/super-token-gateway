'use client';

import { Tabs } from '@base-ui/react/tabs';
import { PublicQueryProvider } from '../../../lib/query';
import { useState, type ReactNode } from 'react';
import { useTranslations } from '../../../lib/i18n';
import { Button } from '../../../components/ui/button';
import { useIntegrationExamples } from './use-integration-examples';
import { IntegrationCodePanel } from './integration-code-panel';
import type { RequestExample } from './integration-contract';
import type { PublicIntegrationExamples } from '../../../lib/content/contracts.generated';

interface Selection {
  exampleId: string;
  recipeKey: string;
}
interface BrowserProps {
  instructions?: ReactNode;
  exampleTitle?: string;
  slug: string;
  locale: string;
  modelId: string;
  examples: RequestExample[];
  initial: PublicIntegrationExamples | null;
  dataUpdatedAt?: number;
  preview?: boolean;
}

export function integrationTarget(
  identity: { slug: string; locale: string },
  selection: Selection,
  preview = false,
) {
  return `/api/content-integrations?${new URLSearchParams({ slug: identity.slug, locale: identity.locale, exampleId: selection.exampleId, recipeKey: selection.recipeKey, ...(preview ? { preview: '1' } : {}) })}`;
}

function useIntegrationSelection(props: BrowserProps) {
  const { slug, locale, examples, initial, preview = false } = props;
  const [selection, setSelection] = useState<Selection>({
    exampleId: examples[0]?.id ?? '',
    recipeKey: 'core.http',
  });
  const example = examples.find((row) => row.id === selection.exampleId) ?? examples[0];
  const recipe =
    example?.recipeKeys.find((key) => key === selection.recipeKey) ?? example?.recipeKeys[0];
  const active = example && recipe ? { example, recipe } : null;
  const target = active
    ? integrationTarget(
        { slug, locale },
        { exampleId: active.example.id, recipeKey: active.recipe },
        preview,
      )
    : null;
  const initialTarget = initial ? integrationTarget({ slug, locale }, initial, preview) : null;
  return { active, setSelection, target, initialTarget };
}

export function ModelIntegrationBrowser(props: BrowserProps) {
  return (
    <PublicQueryProvider>
      <IntegrationBrowserContent {...props} />
    </PublicQueryProvider>
  );
}

function IntegrationBrowserContent(props: BrowserProps) {
  const t = useTranslations('cmsModel');
  const { active, setSelection, target, initialTarget } = useIntegrationSelection(props);
  const result = useIntegrationExamples({
    target,
    modelId: props.modelId,
    initial: props.initial,
    dataUpdatedAt: props.dataUpdatedAt,
    initialTarget,
  });
  if (!active) return null;
  const { recipe, example } = active;
  const chat = example.flowKey.startsWith('chat.');
  const panel = <IntegrationResult key={target} result={result} preview={props.preview ?? false} />;
  const code = chat ? (
    <ChatProtocols
      recipe={recipe}
      recipes={example.recipeKeys}
      onChange={(recipeKey) => setSelection({ exampleId: example.id, recipeKey })}
    >
      {panel}
    </ChatProtocols>
  ) : (
    panel
  );
  const choose = (value: unknown) => {
    if (typeof value === 'string') setSelection({ exampleId: value, recipeKey: 'core.http' });
  };
  return (
    <Tabs.Root
      value={example.id}
      onValueChange={choose}
      className="grid min-w-0 grid-cols-1 items-start gap-8 lg:grid-cols-12"
    >
      <div className="min-w-0 lg:col-span-5">
        {props.instructions}
        <div className="mt-6 space-y-2 border-t border-border pt-5">
          {props.exampleTitle && (
            <h3 className="font-heading text-base font-bold wrap-anywhere">{props.exampleTitle}</h3>
          )}
          {props.examples.length > 1 ? (
            <Tabs.List aria-label={t('integrationMethod')} className="flex flex-wrap gap-1.5">
              {props.examples.map((item) => (
                <Tabs.Tab
                  key={item.id}
                  value={item.id}
                  className="min-h-10 max-w-full rounded-control bg-muted px-3 py-2 text-start text-sm wrap-anywhere text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring data-active:bg-primary data-active:text-primary-foreground"
                >
                  {item.title}
                </Tabs.Tab>
              ))}
            </Tabs.List>
          ) : (
            <p className="text-sm font-semibold wrap-anywhere">{example.title}</p>
          )}
          {example.description && (
            <p className="text-sm leading-relaxed wrap-anywhere text-on-surface-variant">
              {example.description}
            </p>
          )}
        </div>
      </div>
      {props.examples.length > 1 ? (
        <Tabs.Panel key={example.id} value={example.id} className="min-w-0 lg:col-span-7">
          {code}
        </Tabs.Panel>
      ) : (
        <div className="min-w-0 lg:col-span-7">{code}</div>
      )}
    </Tabs.Root>
  );
}

function ChatProtocols({
  recipe,
  recipes,
  onChange,
  children,
}: {
  recipe: string;
  recipes: string[];
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  const t = useTranslations('cmsModel');
  const entries = [
    ...new Set(recipes.map((key) => (key === 'core.responses' ? 'core.http' : key))),
  ];
  const methods =
    recipe === 'core.anthropic'
      ? [{ value: 'core.anthropic', title: 'Messages API' }]
      : [
          { value: 'core.http', title: 'Completions API' },
          { value: 'core.responses', title: 'Responses API' },
        ];
  const activeEntry = recipe === 'core.responses' ? 'core.http' : recipe;
  function selectRecipe(value: unknown) {
    if (typeof value === 'string' && recipes.includes(value)) onChange(value);
  }
  return (
    <Tabs.Root
      value={activeEntry}
      onValueChange={(value) => {
        selectRecipe(
          value === 'core.http' && !recipes.includes('core.http') ? 'core.responses' : value,
        );
      }}
      className="min-w-0"
    >
      <Tabs.List
        aria-label={t('integrationEntry')}
        className="mb-5 flex min-w-0 gap-6 overflow-x-auto border-b border-border"
      >
        {entries.map((entry) => (
          <Tabs.Tab
            key={entry}
            value={entry}
            className="min-h-11 shrink-0 border-b-2 border-transparent px-1 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring data-active:border-foreground data-active:text-foreground"
          >
            {entry === 'core.anthropic' ? 'Anthropic API' : 'OpenAI API'}
          </Tabs.Tab>
        ))}
        {!recipes.includes('core.anthropic') && (
          <Tabs.Tab
            value="anthropic"
            disabled
            title={t('apiNotPublished')}
            className="min-h-11 shrink-0 cursor-not-allowed border-b-2 border-transparent px-1 text-sm text-muted-foreground opacity-50"
          >
            Anthropic API
          </Tabs.Tab>
        )}
      </Tabs.List>
      <Tabs.Panel key={activeEntry} value={activeEntry}>
        <Tabs.Root value={recipe} onValueChange={selectRecipe} className="grid min-w-0 grid-cols-1">
          <Tabs.List
            aria-label={t('integrationMethod')}
            className="mb-6 flex w-fit max-w-full min-w-0 items-center gap-1 overflow-x-auto rounded-control bg-muted p-1"
          >
            {methods.map(({ value, title }) => (
              <Tabs.Tab
                key={value}
                value={value}
                disabled={!recipes.includes(value)}
                title={!recipes.includes(value) ? t('apiNotPublished') : undefined}
                className="min-h-10 shrink-0 rounded-control px-4 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring data-active:bg-card data-active:text-foreground data-active:shadow-sm disabled:cursor-not-allowed disabled:opacity-50"
              >
                {title}
              </Tabs.Tab>
            ))}
          </Tabs.List>
          <Tabs.Panel value={recipe} className="contents">
            {children}
          </Tabs.Panel>
        </Tabs.Root>
      </Tabs.Panel>
    </Tabs.Root>
  );
}

function IntegrationResult({
  result,
  preview,
}: {
  result: ReturnType<typeof useIntegrationExamples>;
  preview: boolean;
}) {
  const t = useTranslations('cmsModel');
  const auth = useTranslations('auth');
  const errors = useTranslations('auth.errors');
  if (result.data) return <IntegrationCodePanel data={result.data} />;
  const contentKey = result.failure === 'not-found' || preview ? 'apiNotPublished' : 'noContent';
  const message = result.failure === 'unavailable' ? errors('business') : t(contentKey);
  return (
    <div
      role="status"
      className="col-span-full min-h-56 border-t p-6 text-sm text-muted-foreground"
    >
      <p>{message}</p>
      {result.failure !== null && (
        <Button variant="outline" className="mt-3" onClick={result.retry}>
          {auth('retry')}
        </Button>
      )}
    </div>
  );
}
