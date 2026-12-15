import { isUuid } from '../../lib/validation';
import type { DateRangeSelection } from './date-range';

export type ConsoleSection =
  | 'dashboard'
  | 'keys'
  | 'usage'
  | 'billing'
  | 'alerts'
  | 'preferences'
  | 'support'
  | 'teams'
  | 'profile';

export type TeamConsoleSection = 'overview' | 'usage' | 'keys' | 'billing' | 'members';

export type ParsedConsoleWorkspace =
  | { kind: 'personal'; section: ConsoleSection }
  | { kind: 'team'; teamId: string; section: TeamConsoleSection };

export const personalConsoleDashboardHref = '/console?workspace=personal';

export function getConsoleHref(section: ConsoleSection = 'dashboard') {
  return section === 'dashboard' ? '/console' : `/console/${section}`;
}

export function getTeamConsoleHref(teamId: string, section: TeamConsoleSection = 'overview') {
  return section === 'overview'
    ? `/console/teams/${teamId}`
    : `/console/teams/${teamId}/${section}`;
}

export function getConsoleEntryHref(href: string, anonymous: boolean) {
  return anonymous ? `/login?next=${encodeURIComponent(href)}` : href;
}

export function getUsageReportHref(
  path: string,
  range: DateRangeSelection | null,
  options?: { model?: string; section?: 'by-member' | 'by-model' },
) {
  const { model, section } = options ?? {};
  const params = new URLSearchParams(range ? { from: range.from, to: range.to } : {});
  if (model) params.set('model', model);
  return `${path}${params.size > 0 ? `?${params}` : ''}${section ? `#${section}` : ''}`;
}

const TEAM_SECTIONS: readonly TeamConsoleSection[] = ['usage', 'keys', 'billing', 'members'];
const PERSONAL_SECTIONS: readonly ConsoleSection[] = [
  'keys',
  'usage',
  'billing',
  'alerts',
  'preferences',
  'support',
  'teams',
  'profile',
];

function matchTeamSection(value: string | undefined): TeamConsoleSection {
  return TEAM_SECTIONS.find((section) => section === value) ?? 'overview';
}

function matchPersonalSection(value: string | undefined): ConsoleSection {
  if (value === 'recharges') return 'billing';
  return PERSONAL_SECTIONS.find((section) => section === value) ?? 'dashboard';
}

export function parseConsoleWorkspace(pathname: string): ParsedConsoleWorkspace {
  const normalized = pathname.replace(/\/+$/, '');
  const teamMatch = /\/console\/teams\/([^/]+)(?:\/([^/]+))?/.exec(normalized);
  if (teamMatch) {
    const [, teamId, sub] = teamMatch;
    if (teamId && isUuid(teamId) && teamId === teamId.toLowerCase()) {
      return { kind: 'team', teamId, section: matchTeamSection(sub) };
    }
  }
  const personalMatch = /\/console\/([^/]+)/.exec(normalized);
  const personalSegment = personalMatch?.[1];
  return { kind: 'personal', section: matchPersonalSection(personalSegment) };
}
