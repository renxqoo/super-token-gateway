'use client';

import { useState, type ReactNode } from 'react';
import { tokenizeCode } from '../../components/content/code-block-highlight';
import { CopyButton } from '../../components/ui/copy-button';
import { cn } from '../../lib/cn';
import { getDocumentationHref } from '../../lib/documentation';
import { useLocale } from '../../lib/i18n';
import { PublishedLink } from '../site';
import {
  CLI_INSTALL_CLIENTS,
  CLI_INSTALL,
  INDEX_COMMAND,
  FULL_INDEX_COMMAND,
} from './cli-mcp-data';
import { useCliMcpLabels } from './cli-mcp-labels';

type Path = 'remote' | 'cli' | 'skill';
type Client = (typeof CLI_INSTALL_CLIENTS)[number];
type Labels = ReturnType<typeof useCliMcpLabels>;
interface Step {
  title: string;
  body: ReactNode;
  code?: string;
  filename?: string;
  json?: boolean;
  link?: 'keys' | 'docs';
}

function instructions(path: Path, client: Client | undefined, t: Labels): Step[] {
  if (path === 'skill') {
    return [
      { title: t('index'), body: t('indexBody'), filename: '/llms.txt', code: INDEX_COMMAND },
      {
        title: t('full'),
        body: t('fullBody'),
        filename: '/llms-full.txt',
        code: FULL_INDEX_COMMAND,
      },
      { title: t('docs'), body: t('docsBody'), link: 'docs' },
    ];
  }
  const key: Step = { title: t('stepKey'), body: t('keyBody'), link: 'keys' };
  if (path === 'cli' || !client) {
    return [
      key,
      { title: t('install'), body: t('installBody'), filename: t('terminal'), code: CLI_INSTALL },
      {
        title: t('check'),
        body: t('checkBody'),
        filename: t('terminal'),
        code: 'oneaster models --category image',
      },
    ];
  }
  return [
    key,
    {
      title: t('add', { client: client.label }),
      body: t.rich('addBody', {
        file: client.file,
        code: (chunks) => (
          <code dir="ltr" className="font-mono-tabular text-xs wrap-anywhere text-foreground">
            {chunks}
          </code>
        ),
      }),
      code: client.code,
      filename: `${client.file} · MCP (npx)`,
      json: true,
    },
    {
      title: t('invoke'),
      body: t('invokeBody', { client: client.label }),
      filename: client.label,
      code: t.markup('promptImage', { code: (chunks) => chunks }),
    },
  ];
}

function TerminalLink({ step }: { step: Step }) {
  const t = useCliMcpLabels();
  const locale = useLocale();
  const action =
    'inline-flex rounded-full bg-white px-5 py-2.5 text-sm font-semibold text-[#0b0d12] hover:bg-slate-100 dark:text-primary-foreground dark:hover:bg-primary-hover';
  return (
    <div className="my-auto max-w-md p-2">
      <p className="mb-3 text-xl font-bold text-white">{step.title}</p>
      <p className="mb-6 text-sm leading-relaxed text-slate-300">{step.body}</p>
      {step.link === 'keys' ? (
        <PublishedLink
          link={{ kind: 'action', action: 'console', section: 'keys', label: t('key') }}
          className={action}
        >
          {t('key')} →
        </PublishedLink>
      ) : (
        <a
          href={getDocumentationHref(locale)}
          className={action}
          target="_blank"
          rel="noopener noreferrer"
        >
          {t('ctaDocs')} ↗
        </a>
      )}
    </div>
  );
}

function ConfigCode({ code }: { code: string }) {
  return tokenizeCode(code, 'json').map(({ kind, value }, index) => (
    <span
      key={index}
      className={cn(kind === 'property' && 'text-[#38bdf8]', kind === 'string' && 'text-[#fcd34d]')}
    >
      {value}
    </span>
  ));
}

function Companion() {
  const t = useCliMcpLabels();
  return (
    <div className="mt-6 border-t border-white/10 pt-5">
      <p className="font-mono-tabular mb-2 text-[11.5px] text-slate-400"># {t('companion')}</p>
      <pre
        dir="ltr"
        tabIndex={0}
        className="font-mono-tabular overflow-x-auto rounded-xl bg-[#141821] dark:bg-code-subtle px-4 py-3 text-start text-[12.5px] leading-normal focus-visible:outline-2"
      >
        <code>
          <span className="text-[#f59e0b] select-none">$ </span>oneaster image{' '}
          <span className="text-[#fcd34d]">"amber glass perfume flacon"</span>
          {' \\\n  --model '}
          <span className="text-[#38bdf8]">openai/gpt-image-2-2k</span> --max-credits 0.10 --out
          ./hero.png
        </code>
      </pre>
    </div>
  );
}

function Terminal({ step, naturalLanguage }: { step: Step; naturalLanguage: boolean }) {
  const t = useCliMcpLabels();
  const { code } = step;
  const copyLabel = step.json ? t('copyJson') : t('commands');
  return (
    <div className="flex min-w-0 flex-col justify-between rounded-2xl bg-code-surface p-4 text-slate-200 shadow-inner sm:p-6 lg:col-span-7 lg:min-h-[462px]">
      {code ? (
        <div>
          <div className="mb-5 flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-4">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="size-2.5 shrink-0 rounded-full bg-[#f59e0b]" />
              <bdi className="font-mono-tabular text-xs wrap-anywhere text-slate-300">
                {step.filename}
              </bdi>
            </div>
            <CopyButton
              key={code}
              value={code}
              label={naturalLanguage ? t('copy') : copyLabel}
              copiedLabel={t('copied')}
              failedLabel={t('failed')}
              className="bg-white/10 px-3.5 py-1 leading-normal text-white hover:bg-white/20 focus-visible:outline-2"
            />
          </div>
          <pre
            dir={naturalLanguage ? 'auto' : 'ltr'}
            tabIndex={0}
            className={cn(
              'font-mono-tabular overflow-x-auto text-start text-[13px] leading-[1.4] focus-visible:outline-2',
              naturalLanguage && 'whitespace-pre-wrap wrap-anywhere',
            )}
          >
            <code>{step.json ? <ConfigCode code={code} /> : code}</code>
          </pre>
        </div>
      ) : (
        <TerminalLink step={step} />
      )}
      {step.json && <Companion />}
    </div>
  );
}

const clients = [...CLI_INSTALL_CLIENTS.map((client) => client.id), 'terminal'] as const;
const paths = ['remote', 'cli', 'skill'] as const;

export function CliMcpWorkbench() {
  const t = useCliMcpLabels();
  const [path, setPath] = useState<Path>('remote');
  const [clientId, setClientId] = useState<(typeof clients)[number]>('cursor');
  const [active, setActive] = useState(1);
  const client = CLI_INSTALL_CLIENTS.find((entry) => entry.id === clientId);
  const steps = instructions(path, client, t);
  return (
    <section aria-label={t('setup')} className="mx-auto max-w-7xl px-4 pb-20 sm:px-6 lg:px-8">
      <div className="flex justify-center">
        <div className="inline-flex flex-wrap items-center justify-center gap-1 rounded-3xl bg-[#eaecef] p-1 md:rounded-action dark:bg-surface-container">
          {paths.map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={path === key}
              onClick={() => {
                setPath(key);
                setActive(1);
              }}
              className="rounded-full px-5 py-2 text-[13.5px] font-medium text-slate-600 transition-colors hover:text-foreground focus-visible:outline-2 aria-pressed:bg-card aria-pressed:font-semibold aria-pressed:text-foreground aria-pressed:shadow-sm dark:text-on-surface-variant"
            >
              {key === 'cli' ? 'OneAster CLI (npm / bun)' : t(key)}
            </button>
          ))}
        </div>
      </div>
      {path === 'remote' && (
        <div className="mt-5 flex flex-wrap justify-center gap-2.5">
          {clients.map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={clientId === id}
              onClick={() => {
                setClientId(id);
                setActive(1);
              }}
              className="inline-flex items-center gap-2 rounded-full bg-card/80 px-4 py-2 text-[13px] font-medium text-slate-600 transition-colors hover:text-foreground focus-visible:outline-2 aria-pressed:bg-foreground aria-pressed:font-semibold aria-pressed:text-background dark:text-on-surface-variant"
            >
              {id === clientId && (
                <span className="size-1.5 rounded-full bg-brand-amber dark:bg-primary-foreground" />
              )}
              {CLI_INSTALL_CLIENTS.find((item) => item.id === id)?.label ?? t('terminal')}
            </button>
          ))}
        </div>
      )}
      <div className="mt-6 grid items-stretch gap-6 rounded-[32px] bg-card p-4 shadow-[0_12px_40px_rgba(15,23,42,0.06)] sm:gap-10 sm:p-10 lg:grid-cols-12">
        <div className="flex min-w-0 flex-col justify-center gap-4 lg:col-span-5">
          {steps.map(({ title, body }, index) => (
            <button
              key={index}
              type="button"
              aria-pressed={active === index}
              onClick={() => setActive(index)}
              className="group/step flex items-start gap-4 rounded-2xl p-4 text-start transition-colors hover:bg-surface-subtle focus-visible:outline-2 aria-pressed:bg-[#f6f8fa] sm:p-5 dark:aria-pressed:bg-surface-container"
            >
              <span className="font-mono-tabular mt-1 text-xs font-semibold text-slate-400 group-aria-pressed/step:text-brand-amber">
                0{index + 1}
              </span>
              <span className="min-w-0">
                <span className="mb-1 block text-base leading-normal font-bold">{title}</span>
                <span className="block text-[13.5px] leading-relaxed text-slate-600 dark:text-on-surface-variant">
                  {body}
                </span>
              </span>
            </button>
          ))}
        </div>
        <Terminal
          step={steps[active]}
          naturalLanguage={path === 'remote' && !!client && active === 2}
        />
      </div>
    </section>
  );
}
