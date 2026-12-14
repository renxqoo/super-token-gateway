'use client';

import { Tabs } from '@base-ui/react/tabs';
import { useState } from 'react';
import { Button } from '../../../components/ui/button';
import { Icon } from '../../../components/ui/icon';
import { copyText } from '../../../lib/copy-text';
import { useTranslations } from '../../../lib/i18n';
import type { PublicIntegrationExamples } from '../../../lib/content/contracts.generated';
import { PublishedModelCode } from '../published/published-model-code';
import { integrationLanguageName } from './integration-contract';

export function IntegrationCodePanel({ data }: { data: PublicIntegrationExamples }) {
  const t = useTranslations('cmsModel');
  const [language, setLanguage] = useState(data.examples[0]?.key ?? '');
  const example = data.examples.find((item) => item.key === language) ?? data.examples[0];
  if (!example) return null;
  return (
    <Tabs.Root
      value={example.key}
      onValueChange={(value) => {
        if (typeof value === 'string') setLanguage(value);
      }}
      className="grid min-w-0 grid-cols-1 overflow-hidden rounded-3xl bg-obsidian text-white ambient-shadow-lg"
    >
      <div className="flex min-w-0 items-center gap-3 border-b border-white/[0.08] px-4 py-3 sm:px-5">
        <Tabs.List
          aria-label={t('language')}
          className="inline-flex min-w-0 items-center gap-1 overflow-x-auto rounded-full bg-white/[0.06] p-1 [scrollbar-width:none]"
        >
          {data.examples.map((item) => (
            <Tabs.Tab
              key={item.key}
              value={item.key}
              onFocus={(event) =>
                event.currentTarget.scrollIntoView?.({ block: 'nearest', inline: 'center' })
              }
              className="min-h-8 shrink-0 rounded-full px-3.5 font-mono-tabular text-xs font-medium text-white/65 outline-offset-2 transition-colors hover:text-white focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand-sky data-active:bg-white data-active:font-semibold data-active:text-obsidian"
            >
              {integrationLanguageName(item)}
            </Tabs.Tab>
          ))}
        </Tabs.List>
        <IntegrationCopyButton key={example.key} code={example.code} />
      </div>
      <Tabs.Panel key={example.key} value={example.key} className="min-w-0">
        {example.requirements.length > 0 && (
          <ul
            dir="ltr"
            className="grid gap-1 border-b border-white/[0.08] bg-obsidian-elevated px-5 py-3 font-mono-tabular text-xs leading-5 break-words text-white/65 sm:px-6"
          >
            {example.requirements.map((requirement) => (
              <li key={requirement}>{requirement}</li>
            ))}
          </ul>
        )}
        <PublishedModelCode code={example.code} label={example.language} appearance="subtle" />
      </Tabs.Panel>
    </Tabs.Root>
  );
}

function IntegrationCopyButton({ code }: { code: string }) {
  const t = useTranslations('modelDetail.integration');
  const notice = useTranslations('demo');
  const [copied, setCopied] = useState<boolean | null>(null);
  async function copy() {
    try {
      setCopied(await copyText(code));
    } catch {
      setCopied(false);
    }
  }
  return (
    <div className="relative ms-auto shrink-0">
      <Button
        variant="ghost"
        className="h-8 min-h-8 shrink-0 gap-1.5 rounded-full bg-white/[0.08] px-3 text-xs font-medium text-white/80 hover:bg-white/15 hover:text-white focus-visible:outline-brand-sky"
        onClick={() => void copy()}
        aria-label={t('copy')}
      >
        <Icon name={copied ? 'check' : 'copy'} className="[&_svg]:size-3.5" />
      </Button>
      {copied !== null && (
        <p
          role="status"
          className="absolute end-0 top-full z-10 mt-2 w-max max-w-64 rounded-lg border border-white/15 bg-obsidian-elevated px-3 py-2 text-xs text-white shadow-lg"
        >
          {notice(copied ? 'copySuccess' : 'copyFailure')}
        </p>
      )}
    </div>
  );
}
