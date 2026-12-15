'use client';

import { Badge } from '../../../components/ui/badge';
import { cn } from '../../../lib/cn';
import { useTranslations } from '../../../lib/i18n';
import { Link, usePathname } from '../../../lib/navigation';
import {
  ConsoleDiscoverLinks,
  ConsoleMenu,
  ConsoleNavLink,
  useConsolePageMessages,
  type ConsoleNavSlotProps,
} from '../index';
import {
  getConsoleHref,
  getTeamConsoleHref,
  parseConsoleWorkspace,
  personalConsoleDashboardHref,
  type ConsoleSection,
  type TeamConsoleSection,
} from '../routes';
import type { TeamData, TeamWorkspace } from './team-contract';
import { shortTeamId } from './team-navigation';
import { useTeamWorkspace } from './team-query';

interface TeamNavItem {
  section: TeamConsoleSection;
  icon: string;
  label: string;
}

function buildTeamNavItems({
  team,
  capabilities,
  enabled,
  memberActive,
  labels,
}: {
  team: TeamWorkspace | undefined;
  capabilities: TeamData<'capabilities'> | undefined;
  enabled: boolean;
  memberActive: boolean;
  labels: Record<TeamConsoleSection, string>;
}): TeamNavItem[] {
  const hasCaps = !!capabilities && enabled;
  const leader = !!team && team.role === 'team_leader' && hasCaps && memberActive;
  const showBilling =
    hasCaps &&
    (team?.role === 'team_member' ||
      capabilities.funding_history_read ||
      capabilities.funding ||
      capabilities.member_account_read);
  const showMembers =
    leader && team.status === 'active' && (capabilities.funding || capabilities.invitations);
  const candidates: (TeamNavItem & { visible: boolean })[] = [
    { section: 'overview', icon: 'layout-dashboard', label: labels.overview, visible: true },
    {
      section: 'usage',
      icon: 'chart',
      label: labels.usage,
      visible: leader && capabilities.usage,
    },
    {
      section: 'keys',
      icon: 'key',
      label: labels.keys,
      visible: hasCaps && capabilities.key_management,
    },
    { section: 'billing', icon: 'wallet', label: labels.billing, visible: showBilling },
    { section: 'members', icon: 'layers', label: labels.members, visible: showMembers },
  ];
  return candidates.filter((item) => item.visible);
}

function teamSectionLabel({
  section,
  consoleT,
  teamsT,
}: {
  section: TeamConsoleSection;
  consoleT: ReturnType<typeof useTranslations<'console'>>;
  teamsT: ReturnType<typeof useTranslations<'teams'>>;
}) {
  if (section === 'overview') return consoleT('teamOverviewNav');
  if (section === 'usage') return consoleT('teamUsageNav');
  if (section === 'keys') return teamsT('keys');
  if (section === 'billing') return consoleT('teamBillingNav');
  return consoleT('teamMembersNav');
}

function personalSectionLabel({
  section,
  consoleT,
  shellCopy,
  supportTitle,
}: {
  section: ConsoleSection;
  consoleT: ReturnType<typeof useTranslations<'console'>>;
  shellCopy: ReturnType<typeof useConsolePageMessages>['shell'];
  supportTitle: string;
}) {
  if (section === 'teams') return shellCopy.navTeamWorkspaces;
  if (section === 'billing') return shellCopy.navBilling;
  if (section === 'support') return supportTitle;
  if (section === 'profile') return consoleT('profile.title');
  return consoleT(section);
}

function teamBreadcrumbBadge(
  team: TeamWorkspace,
  teamsT: ReturnType<typeof useTranslations<'teams'>>,
) {
  const roleLabel = teamsT(team.role);
  if (team.status === 'suspended' || team.status === 'suspending') {
    return {
      label: `${roleLabel} · ${teamsT(team.status)}`,
      className: 'border border-amber-300/80 bg-amber-100 text-amber-900',
    };
  }
  if (team.status === 'draft') {
    return {
      label: `${roleLabel} · ${teamsT('notProvisioned')}`,
      className: 'bg-secondary text-secondary-foreground',
    };
  }
  return {
    label: roleLabel,
    className: 'bg-primary text-primary-foreground',
  };
}

function supportSubCrumb(
  pathname: string,
  messages: ReturnType<typeof useTranslations>,
): { parentHref: string; parentLabel: string; currentLabel: string } | null {
  const normalized = pathname.replace(/\/+$/, '');
  const match = /\/console\/support\/(.+)$/.exec(normalized);
  if (!match) return null;
  const [, rest] = match;
  if (rest === 'new')
    return {
      parentHref: getConsoleHref('support'),
      parentLabel: messages('support.title'),
      currentLabel: messages('support.newTicket'),
    };
  if (rest === 'manage')
    return {
      parentHref: getConsoleHref('support'),
      parentLabel: messages('support.title'),
      currentLabel: messages('support.manageTickets'),
    };
  if (rest.startsWith('manage/')) {
    const id = rest.slice('manage/'.length);
    return {
      parentHref: '/console/support/manage',
      parentLabel: messages('support.manageTickets'),
      currentLabel: `#${id.slice(0, 8)}`,
    };
  }
  return {
    parentHref: getConsoleHref('support'),
    parentLabel: messages('support.title'),
    currentLabel: `#${rest.slice(0, 8)}`,
  };
}

export function ConsoleWorkspaceBreadcrumb() {
  const consoleT = useTranslations('console');
  const teamsT = useTranslations('teams');
  const messages = useTranslations();
  const shellCopy = useConsolePageMessages().shell;
  const pathname = usePathname();
  const workspace = parseConsoleWorkspace(pathname);
  const teamId = workspace.kind === 'team' ? workspace.teamId : undefined;
  const { team } = useTeamWorkspace(teamId);

  if (workspace.kind !== 'team') {
    const supportCrumb =
      workspace.section === 'support' ? supportSubCrumb(pathname, messages) : null;
    const sectionLabel = personalSectionLabel({
      section: workspace.section,
      consoleT,
      shellCopy,
      supportTitle: messages('support.title'),
    });
    return (
      <div className="flex min-w-0 items-center gap-2 text-[13.5px]">
        <Link
          href={personalConsoleDashboardHref}
          className="truncate font-medium text-on-surface-variant transition-colors hover:text-foreground"
        >
          {consoleT('personalSpace')}
        </Link>
        <span aria-hidden="true" className="text-outline-variant">
          /
        </span>
        {supportCrumb ? (
          <>
            <Link
              href={supportCrumb.parentHref}
              className="truncate font-medium text-on-surface-variant transition-colors hover:text-foreground"
            >
              {supportCrumb.parentLabel}
            </Link>
            <span aria-hidden="true" className="text-outline-variant">
              /
            </span>
            <span className="truncate font-semibold text-foreground">
              <bdi>{supportCrumb.currentLabel}</bdi>
            </span>
          </>
        ) : (
          <span className="truncate font-semibold text-foreground">{sectionLabel}</span>
        )}
      </div>
    );
  }

  const badge = team ? teamBreadcrumbBadge(team, teamsT) : null;
  const activeLabel = teamSectionLabel({ section: workspace.section, consoleT, teamsT });

  return (
    <div className="flex min-w-0 items-center gap-2 text-xs">
      <span className="inline-flex min-w-0 items-center gap-1.5">
        <Link
          href={getTeamConsoleHref(workspace.teamId, 'overview')}
          className="truncate font-medium text-foreground hover:underline"
        >
          <bdi>{team?.name ?? shortTeamId(workspace.teamId)}</bdi>
        </Link>
        {badge && (
          <Badge
            className={cn('min-h-5 shrink-0 px-2 py-0 text-[11px] font-medium', badge.className)}
          >
            {badge.label}
          </Badge>
        )}
      </span>
      <span aria-hidden="true" className="text-border-strong">
        /
      </span>
      <span className="truncate font-semibold text-foreground">{activeLabel}</span>
    </div>
  );
}

export function ConsoleWorkspaceNav({
  collapsed = false,
  mobile = false,
  onNavigate,
}: ConsoleNavSlotProps) {
  const consoleT = useTranslations('console');
  const teamsT = useTranslations('teams');
  const messages = useTranslations();
  const pathname = usePathname();
  const workspace = parseConsoleWorkspace(pathname);
  const teamId = workspace.kind === 'team' ? workspace.teamId : undefined;
  const { team, capabilities, account, enabled } = useTeamWorkspace(teamId);

  if (workspace.kind !== 'team') {
    return <ConsoleMenu collapsed={collapsed} mobile={mobile} onNavigate={onNavigate} />;
  }

  const memberActive =
    !capabilities?.member_account_read || (!account.error && account.data?.status === 'active');
  const teamItems = buildTeamNavItems({
    team,
    capabilities,
    enabled,
    memberActive,
    labels: {
      overview: consoleT('teamOverviewNav'),
      usage: consoleT('teamUsageNav'),
      keys: teamsT('keys'),
      billing: consoleT('teamBillingNav'),
      members: consoleT('teamMembersNav'),
    },
  });
  const headingClass = collapsed
    ? 'sr-only'
    : 'mt-3 mb-2 px-3 text-[11px] font-medium tracking-wide text-on-surface-variant';

  return (
    <nav
      aria-label={consoleT(mobile ? 'mobileNavigation' : 'navigation')}
      className={cn('flex flex-1 flex-col gap-1', mobile && 'px-3 [&_a]:min-h-11')}
      onClick={onNavigate}
    >
      <span className={headingClass}>{consoleT('workspaceGroup')}</span>
      {teamItems.map((item) => (
        <ConsoleNavLink
          key={item.section}
          href={getTeamConsoleHref(workspace.teamId, item.section)}
          icon={item.icon}
          label={item.label}
          active={workspace.section === item.section}
          collapsed={collapsed}
        />
      ))}
      <span
        className={
          collapsed
            ? 'sr-only'
            : 'mt-5 mb-2 px-3 text-[11px] font-medium tracking-wide text-on-surface-variant'
        }
      >
        {consoleT('supportGroup')}
      </span>
      <ConsoleNavLink
        href={getConsoleHref('support')}
        icon="mail"
        label={messages('support.title')}
        active={false}
        collapsed={collapsed}
      />
      <ConsoleDiscoverLinks collapsed={collapsed} mobile={mobile} />
    </nav>
  );
}
