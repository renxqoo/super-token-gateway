'use client';

import { useEffect, useId, useRef } from 'react';
import { Button } from '../../../components/ui/button';
import { Card } from '../../../components/ui/card';
import { Icon } from '../../../components/ui/icon';
import { Textarea } from '../../../components/ui/textarea';
import { toast } from '../../../components/ui/toast';
import { copyText } from '../../../lib/copy-text';
import { getDocumentationHref } from '../../../lib/documentation';
import { useLocale, useTranslations } from '../../../lib/i18n';
import { Link } from '../../../lib/navigation';
import { useConsolePageMessages } from '../index';

export function CoreApiConnection({
  origin,
  resources = false,
}: {
  origin: string | null;
  resources?: boolean;
}) {
  const t = useTranslations('cmsModel');
  const locale = useLocale();
  const titleId = useId();
  const copy = useConsolePageMessages().overview;
  return (
    <Card
      role="region"
      aria-labelledby={titleId}
      className="space-y-4 rounded-2xl border border-border bg-card p-4 shadow-xs sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2
          id={titleId}
          className="flex items-center gap-2 font-heading text-base font-semibold tracking-tight"
        >
          <Icon name="code" className="text-brand-secondary" />
          {t('apiDocumentation')}
        </h2>
        <div className="flex flex-wrap gap-4 text-[13px] font-medium text-brand-secondary">
          {resources && (
            <>
              <Link href="/coding-agents" className="hover:underline">
                {copy.claudeCodeLink}
              </Link>
              <Link href="/cli-mcp" className="hover:underline">
                {copy.cliMcpLink}
              </Link>
            </>
          )}
          <a
            href={getDocumentationHref(locale)}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 hover:underline"
          >
            {t('readDocs')} <Icon name="arrow-up-right" className="[&_svg]:size-3.5" />
          </a>
        </div>
      </div>
      {origin && <ConnectionFields key={origin + locale} origin={origin} />}
    </Card>
  );
}

function ConnectionFields({ origin }: { origin: string }) {
  const t = useTranslations('cmsModel');
  const copying = useRef({ active: false, revision: 0 });
  useEffect(() => {
    const { current } = copying;
    current.active = true;
    return () => {
      current.active = false;
      current.revision++;
    };
  }, []);
  async function copy(url: string) {
    const revision = ++copying.current.revision;
    const copied = await copyText(url);
    if (copying.current.active && copying.current.revision === revision)
      toast.add({
        title: t(copied ? 'copied' : 'copyFailed'),
        type: copied ? 'success' : 'error',
      });
  }
  return (
    <div className="grid min-w-0 gap-3 lg:grid-cols-2">
      <ConnectionEndpoint
        protocol="openai"
        url={`${origin}/v1`}
        onCopy={() => void copy(`${origin}/v1`)}
      />
      <ConnectionEndpoint protocol="anthropic" url={origin} onCopy={() => void copy(origin)} />
    </div>
  );
}

function ConnectionEndpoint({
  protocol,
  url,
  onCopy,
}: {
  protocol: 'openai' | 'anthropic';
  url: string;
  onCopy: () => void;
}) {
  const t = useTranslations('docs');
  const id = useId();
  const name = protocol === 'openai' ? 'OpenAI API' : 'Anthropic (Claude) API';
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 rounded-xl bg-surface-low px-3 py-2">
      <label
        id={`${id}-label`}
        htmlFor={id}
        className="col-span-2 text-xs font-medium text-on-surface-variant"
      >
        {name}
      </label>
      <div
        data-url={url}
        dir="ltr"
        className="relative min-w-0 font-mono text-[13px] leading-5 break-all whitespace-pre-wrap after:invisible after:block after:content-[attr(data-url)]"
      >
        <Textarea
          id={id}
          readOnly
          value={url}
          className="absolute inset-0 h-full min-h-0 resize-none overflow-hidden rounded-sm border-0 bg-transparent p-0 font-mono text-[13px] leading-5 break-all whitespace-pre-wrap focus-visible:outline-2 focus-visible:outline-ring"
          onFocus={(event) => event.currentTarget.select()}
        />
      </div>
      <Button
        variant="ghost"
        className="h-7 min-h-7 shrink-0 gap-1 rounded-md px-2 text-xs text-muted-foreground hover:text-foreground"
        aria-labelledby={`${id}-copy ${id}-label`}
        onClick={onCopy}
      >
        <Icon name="copy" className="[&_svg]:size-3.5" />
        <span id={`${id}-copy`}>{t('copy')}</span>
      </Button>
    </div>
  );
}
