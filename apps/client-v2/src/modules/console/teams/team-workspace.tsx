'use client';

import { useState } from 'react';
import { Tabs } from '@base-ui/react/tabs';
import { Badge } from '../../../components/ui/badge';
import { Button } from '../../../components/ui/button';
import { ButtonLink } from '../../../components/ui/button-link';
import { useTranslations } from '../../../lib/i18n';
import { getTeamConsoleHref } from '../routes';
import {
  teamSections,
  type TeamData,
  type TeamSection,
  type TeamWorkspace as Workspace,
} from './team-contract';
import { TeamFundingHistory } from './team-funding-history';
import { TeamInvitations } from './team-invitations';
import { TeamMembers } from './team-members';
import { teamSectionAccess } from './team-navigation';
import type { TeamActions } from './team-operation';
import { TeamPendingOperations } from './team-pending-operations';
import { useTeamWorkspace, type useTeamQuery } from './team-query';
import {
  TeamCredit,
  TeamMetrics,
  TeamReadState,
  TeamStatusMessage,
  TeamUnavailable,
} from './team-ui';
import { TeamUsage } from './team-usage';

interface WorkspaceProps {
  teamId: string;
  actions: TeamActions;
  now: number;
}

export function TeamWorkspace(props: WorkspaceProps) {
  const { team, capabilities, enabled, account, error, pending, refresh } = useTeamWorkspace(
    props.teamId,
  );
  if (capabilities && !enabled) return <TeamUnavailable />;
  if (team && capabilities)
    return (
      <TeamWorkspaceContent {...props} team={team} capabilities={capabilities} account={account} />
    );
  return <TeamReadState error={error} pending={pending} onRefresh={() => void refresh()} />;
}

function TeamWorkspaceContent({
  teamId,
  team,
  capabilities,
  account,
  actions,
  now,
}: WorkspaceProps & {
  team: Workspace;
  capabilities: TeamData<'capabilities'>;
  account: ReturnType<typeof useTeamQuery<'account'>>;
}) {
  const t = useTranslations('teams');
  const [selectedSection, setSection] = useState<TeamSection>();
  const active = team.status === 'active';
  const memberActive =
    !capabilities.member_account_read || (!account.error && account.data?.status === 'active');
  const access = teamSectionAccess(team, capabilities, account.error ? undefined : account.data);
  const sections = teamSections.filter((item) => access[item]);
  const section = selectedSection && access[selectedSection] ? selectedSection : sections[0];
  const canAct = active && memberActive;
  const content = section && (
    <WorkspaceSection
      teamId={teamId}
      teamName={team.name}
      now={now}
      section={section}
      actions={actions}
      canAct={canAct}
      canInvite={canAct && access.invitations}
      account={account}
    />
  );
  return (
    <div className="min-w-0 space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-2xl font-semibold wrap-anywhere">
            <bdi>{team.name}</bdi>
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">{t(team.role)}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge>{t(team.status === 'draft' ? 'notProvisioned' : team.status)}</Badge>
          <ButtonLink variant="outline" href={getTeamConsoleHref(teamId, 'overview')}>
            {t('openWorkspace')}
          </ButtonLink>
        </div>
      </header>
      {team.status === 'draft' && (
        <TeamStatusMessage>{t('teamAwaitingProvision')}</TeamStatusMessage>
      )}
      <TeamPendingOperations teamId={teamId} actions={actions} />
      {section && (
        <WorkspaceTabs section={section} sections={sections} onChange={setSection}>
          {content}
        </WorkspaceTabs>
      )}
    </div>
  );
}

function WorkspaceTabs({
  section,
  sections,
  onChange,
  children,
}: {
  section: TeamSection;
  sections: TeamSection[];
  onChange: (section: TeamSection) => void;
  children: React.ReactNode;
}) {
  const t = useTranslations('teams');
  if (sections.length === 1)
    return (
      <div className="space-y-4">
        <h3 className="text-base font-semibold">{t(section)}</h3>
        {children}
      </div>
    );
  return (
    <Tabs.Root
      value={section}
      onValueChange={(value: unknown) => {
        const next = sections.find((item) => item === value);
        if (next) onChange(next);
      }}
      className="space-y-5"
    >
      <Tabs.List aria-label={t('teamNavigation')} className="flex flex-wrap gap-2 border-b pb-3">
        {sections.map((item) => (
          <Tabs.Tab
            key={item}
            value={item}
            render={
              <Button variant={section === item ? 'default' : 'ghost'} className="px-3 sm:px-4" />
            }
          >
            {t(item)}
          </Tabs.Tab>
        ))}
      </Tabs.List>
      <Tabs.Panel key={section} value={section} className="min-w-0">
        {children}
      </Tabs.Panel>
    </Tabs.Root>
  );
}

function WorkspaceSection({
  teamId,
  teamName,
  section,
  actions,
  now,
  canAct,
  canInvite,
  account,
}: WorkspaceProps & {
  teamName: string;
  section: TeamSection;
  canAct: boolean;
  canInvite: boolean;
  account: ReturnType<typeof useTeamQuery<'account'>>;
}) {
  switch (section) {
    case 'overview':
      return <TeamMemberAccount account={account} />;
    case 'members':
      return (
        <TeamMembers teamId={teamId} actions={actions} canWrite={canAct} canInvite={canInvite} />
      );
    case 'invitations':
      return <TeamInvitations teamId={teamId} actions={actions} canWrite={canAct} />;
    case 'history':
      return <TeamFundingHistory teamId={teamId} teamName={teamName} />;
    case 'usage':
      return <TeamUsage teamId={teamId} now={now} teamName={teamName} />;
  }
  return null;
}

function TeamMemberAccount({ account }: { account: ReturnType<typeof useTeamQuery<'account'>> }) {
  const t = useTranslations('teams');
  const analytics = useTranslations('analytics.core');
  const member = account.error ? undefined : account.data;
  if (!member)
    return (
      <TeamReadState
        error={account.error}
        pending={account.isFetching}
        onRefresh={() => void account.refresh()}
      />
    );
  if (!member.account_provisioned)
    return <TeamStatusMessage>{t('notProvisioned')}</TeamStatusMessage>;
  const entries = [
    { label: t('available'), value: <TeamCredit value={member.available_quota} /> },
    { label: t('used'), value: <TeamCredit value={member.used_quota} /> },
    ...(member.held_quota == null
      ? []
      : [
          {
            label: analytics('billingStates.reserved'),
            value: <TeamCredit value={member.held_quota} />,
          },
        ]),
    { label: t('status'), value: t(member.status) },
    {
      label: t('memberId'),
      value: <bdi className="block break-all font-mono text-sm">{member.member_id}</bdi>,
    },
  ];
  return (
    <>
      <TeamMetrics entries={entries} />
      {member.role === 'team_member' && member.available_quota === '0' && (
        <p className="text-sm text-muted-foreground">{t('teamBalanceHelp')}</p>
      )}
    </>
  );
}
