'use client';

import { useId, useState, type ReactNode } from 'react';
import { ChevronDown, FolderKanban, History, type LucideIcon } from 'lucide-react';
import { Button } from '../../../components/ui/button';
import { Card } from '../../../components/ui/card';
import { useTranslations } from '../../../lib/i18n';
import { ConsoleReport, useConsolePageMessages } from '../index';

interface ProjectCost {
  id: string;
  project: string;
  center: string | null;
  requests: string | null;
  tokens: string | null;
  chargeMicro: string | null;
}

interface AuditEvent {
  id: string;
  createdAt: string;
  actor: string | null;
  action: string;
  target: string | null;
  sourceIp: string | null;
}

function ReportSection({
  icon: Icon,
  title,
  children,
}: {
  icon: LucideIcon;
  title: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <Card className="min-w-0 overflow-hidden rounded-2xl border shadow-xs">
      <h2>
        <Button
          variant="ghost"
          className="min-h-14 w-full justify-start rounded-none px-5 text-start text-sm text-foreground"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
        >
          <Icon className="text-brand-secondary" aria-hidden />
          {title}
          <ChevronDown className={open ? 'ms-auto rotate-180' : 'ms-auto'} aria-hidden />
        </Button>
      </h2>
      <div id={id} hidden={!open} className="border-t">
        {open && children}
      </div>
    </Card>
  );
}

export function TeamReports({
  projects = [],
  events = [],
}: {
  projects?: readonly ProjectCost[];
  events?: readonly AuditEvent[];
}) {
  const copy = useConsolePageMessages().tools;
  const t = useTranslations('analytics.core');
  return (
    <>
      <ReportSection title={copy.costs} icon={FolderKanban}>
        <ConsoleReport
          title={copy.costs}
          rows={projects}
          file="oneaster_projects.csv"
          facet={{
            key: 'center',
            label: copy.center,
            values: [...new Set(projects.flatMap((row) => (row.center ? [row.center] : [])))],
          }}
          columns={[
            { key: 'project', label: copy.project },
            { key: 'center', label: copy.center },
            { key: 'requests', label: copy.requests, format: 'count' },
            { key: 'tokens', label: t('totalTokens'), format: 'count' },
            { key: 'chargeMicro', label: t('charge'), format: 'credits' },
          ]}
        />
      </ReportSection>
      <ReportSection title={copy.audit} icon={History}>
        <ConsoleReport
          title={copy.audit}
          rows={events}
          file="oneaster_audit.csv"
          facet={{
            key: 'action',
            label: copy.action,
            values: [...new Set(events.map((row) => row.action))],
          }}
          columns={[
            { key: 'createdAt', label: t('localTime'), format: 'time' },
            { key: 'actor', label: copy.actor },
            { key: 'action', label: copy.action },
            { key: 'target', label: copy.target },
            { key: 'sourceIp', label: copy.sourceIp },
          ]}
        />
      </ReportSection>
    </>
  );
}
