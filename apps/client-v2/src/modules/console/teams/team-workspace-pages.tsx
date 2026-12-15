'use client';

import { useState } from 'react';
import { Tabs } from '@base-ui/react/tabs';
import { Button } from '../../../components/ui/button';
import { Icon } from '../../../components/ui/icon';
import { toast } from '../../../components/ui/toast';
import { useTranslations } from '../../../lib/i18n';
import type { DateRangeSelection } from '../index';
import { CoreApiConnection, NewKeySecret } from '../keys';
import { TeamFundingHistory } from './team-funding-history';
import { TeamInvitations } from './team-invitations';
import { TeamKeyCreate } from './team-key-create';
import { TeamKeys } from './team-keys';
import { TeamMembers } from './team-members';
import { TeamMemberUsageList } from './team-member-usage-list';
import type { TeamActions } from './team-operation';
import { TeamPendingOperations } from './team-pending-operations';
import { useTeamRefresh } from './team-query';
import { TeamReadState, TeamUnavailable } from './team-ui';
import { TeamUsage } from './team-usage';
import {
  TeamFundsPoolBar,
  TeamMemberAccountSummary,
  TeamWorkspaceShell,
} from './team-workspace-shell';

export function TeamUsagePage({
  teamId,
  now,
  initial,
}: {
  teamId: string;
  now: number;
  initial?: { range?: DateRangeSelection; model?: string };
}) {
  const keySuffix = `${initial?.range?.from ?? ''}:${initial?.range?.to ?? ''}:${initial?.model ?? ''}`;
  return (
    <TeamWorkspaceShell teamId={teamId}>
      {({ team, capabilities, account, leader }) => {
        if (!capabilities.usage) return <TeamUnavailable />;
        if (team.role === 'team_leader' && capabilities.member_account_read && !account.data) {
          return (
            <TeamReadState
              error={account.error}
              pending={account.isFetching}
              onRefresh={() => void account.refresh()}
            />
          );
        }
        const usage = (
          <TeamUsage
            key={`${teamId}:${leader ? 'leader' : 'member'}:${keySuffix}`}
            teamId={teamId}
            now={now}
            teamName={team.name}
            initial={initial}
          />
        );
        if (leader) return usage;
        return (
          <div className="space-y-5">
            {account.data && <TeamMemberAccountSummary account={account} />}
            {usage}
          </div>
        );
      }}
    </TeamWorkspaceShell>
  );
}

export function TeamKeysPage({
  teamId,
  apiOrigin,
  actions,
}: {
  teamId: string;
  apiOrigin: string | null;
  actions: TeamActions;
}) {
  const t = useTranslations('teams');
  const keys = useTranslations('console.keyPage');
  const refresh = useTeamRefresh();
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState('');
  return (
    <TeamWorkspaceShell
      teamId={teamId}
      renderHeaderActions={({ capabilities, canAct }) =>
        capabilities.key_management && (
          <Button disabled={!canAct} onClick={() => setCreating(true)}>
            <Icon name="plus" />
            {keys('create')}
          </Button>
        )
      }
    >
      {({ capabilities, leader, canAct }) => (
        <div className="space-y-5">
          <CoreApiConnection origin={apiOrigin} />
          {!capabilities.key_management ? (
            <TeamUnavailable />
          ) : (
            <>
              <TeamPendingOperations teamId={teamId} actions={actions} keysOnly />
              <TeamKeys teamId={teamId} actions={actions} leader={leader} canWrite={canAct} />
              {creating && canAct && (
                <TeamKeyCreate
                  teamId={teamId}
                  actions={actions}
                  onClose={() => setCreating(false)}
                  onDone={(receipt) => {
                    setCreating(false);
                    refresh(receipt.teamId);
                    if (receipt.secret) setSecret(receipt.secret);
                    else
                      toast.add({ title: t('secretUnavailable'), type: 'warning', timeout: 12000 });
                  }}
                />
              )}
              {secret && <NewKeySecret secret={secret} onClose={() => setSecret('')} />}
            </>
          )}
        </div>
      )}
    </TeamWorkspaceShell>
  );
}

export function TeamBillingPage({ teamId, now = 0 }: { teamId: string; now?: number }) {
  const t = useTranslations('teams');
  return (
    <TeamWorkspaceShell teamId={teamId}>
      {({ team, capabilities, account, leader }) => {
        const hasFunds = leader && capabilities.funding;
        const hasAccount = !hasFunds && capabilities.member_account_read;
        const hasHistory = leader && capabilities.funding_history_read;
        const hasMemberRequests = team.role === 'team_member';
        if (!hasFunds && !hasAccount && !hasHistory && !hasMemberRequests)
          return <TeamUnavailable />;
        return (
          <div className="space-y-6">
            {hasFunds && <TeamFundsPoolBar teamId={teamId} />}
            {hasAccount && <TeamMemberAccountSummary account={account} />}
            {hasMemberRequests && <TeamMemberUsageList key={teamId} teamId={teamId} now={now} />}
            {hasHistory && (
              <section className="space-y-3">
                <h2 className="text-base font-medium">{t('history')}</h2>
                <TeamFundingHistory teamId={teamId} teamName={team.name} />
              </section>
            )}
          </div>
        );
      }}
    </TeamWorkspaceShell>
  );
}

function TeamMembersTabs({
  teamId,
  actions,
  canMembers,
  canInvitations,
  canAct,
}: {
  teamId: string;
  actions: TeamActions;
  canMembers: boolean;
  canInvitations: boolean;
  canAct: boolean;
}) {
  const t = useTranslations('teams');
  const [tab, setTab] = useState<'members' | 'invitations'>('members');
  if (canMembers && canInvitations) {
    return (
      <Tabs.Root
        value={tab}
        onValueChange={(value: unknown) => {
          if (value === 'members' || value === 'invitations') setTab(value);
        }}
        className="space-y-5"
      >
        <Tabs.List aria-label={t('teamNavigation')} className="flex flex-wrap gap-2 border-b pb-3">
          <Tabs.Tab
            value="members"
            render={<Button variant={tab === 'members' ? 'default' : 'ghost'} />}
          >
            {t('members')}
          </Tabs.Tab>
          <Tabs.Tab
            value="invitations"
            render={<Button variant={tab === 'invitations' ? 'default' : 'ghost'} />}
          >
            {t('invitations')}
          </Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="members" className="min-w-0">
          <TeamMembers
            teamId={teamId}
            actions={actions}
            canWrite={canAct}
            canInvite={canAct && canInvitations}
          />
        </Tabs.Panel>
        <Tabs.Panel value="invitations" className="min-w-0">
          <TeamInvitations teamId={teamId} actions={actions} canWrite={canAct} />
        </Tabs.Panel>
      </Tabs.Root>
    );
  }
  if (canMembers) {
    return (
      <TeamMembers
        teamId={teamId}
        actions={actions}
        canWrite={canAct}
        canInvite={canAct && canInvitations}
      />
    );
  }
  return <TeamInvitations teamId={teamId} actions={actions} canWrite={canAct} />;
}

export function TeamMembersPage({ teamId, actions }: { teamId: string; actions: TeamActions }) {
  return (
    <TeamWorkspaceShell teamId={teamId}>
      {({ team, capabilities, account, leader, canAct }) => {
        if (
          team.role === 'team_leader' &&
          team.status === 'active' &&
          capabilities.member_account_read &&
          !account.data
        ) {
          return (
            <TeamReadState
              error={account.error}
              pending={account.isFetching}
              onRefresh={() => void account.refresh()}
            />
          );
        }
        const canMembers = leader && team.status === 'active' && capabilities.funding;
        const canInvitations = leader && team.status === 'active' && capabilities.invitations;
        if (!canMembers && !canInvitations) return <TeamUnavailable />;
        return (
          <div className="space-y-5">
            <TeamPendingOperations teamId={teamId} actions={actions} />
            <TeamMembersTabs
              teamId={teamId}
              actions={actions}
              canMembers={canMembers}
              canInvitations={canInvitations}
              canAct={canAct}
            />
          </div>
        );
      }}
    </TeamWorkspaceShell>
  );
}
