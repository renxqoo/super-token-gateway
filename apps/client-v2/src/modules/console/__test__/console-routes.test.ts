import { expect, test } from 'vitest';
import {
  getConsoleHref,
  getTeamConsoleHref,
  parseConsoleWorkspace,
  type ConsoleSection,
  type TeamConsoleSection,
} from '../routes';

const teamId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';

test.each([
  ['dashboard', '/console'],
  ['keys', '/console/keys'],
  ['usage', '/console/usage'],
  ['billing', '/console/billing'],
  ['teams', '/console/teams'],
  ['support', '/console/support'],
] satisfies [ConsoleSection, string][])('console section %s maps to its route', (section, href) => {
  expect(getConsoleHref(section)).toBe(href);
});

test('a localized order return stays in billing instead of highlighting overview', () => {
  expect(
    parseConsoleWorkspace('/zh/console/recharges/123e4567-e89b-42d3-a456-426614174000'),
  ).toEqual({ kind: 'personal', section: 'billing' });
});

test('the default console destination is the dashboard', () => {
  expect(getConsoleHref()).toBe('/console');
});

test.each([
  ['overview', `/console/teams/${teamId}`],
  ['usage', `/console/teams/${teamId}/usage`],
  ['keys', `/console/teams/${teamId}/keys`],
  ['billing', `/console/teams/${teamId}/billing`],
  ['members', `/console/teams/${teamId}/members`],
] satisfies [TeamConsoleSection, string][])(
  'team console section %s maps to its scoped route',
  (section, href) => {
    expect(getTeamConsoleHref(teamId, section)).toBe(href);
  },
);

test('parses personal and team workspace context from localized paths', () => {
  expect(parseConsoleWorkspace('/en/console')).toEqual({ kind: 'personal', section: 'dashboard' });
  expect(parseConsoleWorkspace('/zh/console/usage/')).toEqual({
    kind: 'personal',
    section: 'usage',
  });
  expect(parseConsoleWorkspace('/en/console/teams')).toEqual({
    kind: 'personal',
    section: 'teams',
  });
  expect(parseConsoleWorkspace(`/en/console/teams/${teamId}`)).toEqual({
    kind: 'team',
    teamId,
    section: 'overview',
  });
  expect(parseConsoleWorkspace(`/zh/console/teams/${teamId}/usage`)).toEqual({
    kind: 'team',
    teamId,
    section: 'usage',
  });
  expect(parseConsoleWorkspace(`/en/console/teams/${teamId}/billing`)).toEqual({
    kind: 'team',
    teamId,
    section: 'billing',
  });
  expect(parseConsoleWorkspace('/en/console/teams/not-a-uuid/usage')).toEqual({
    kind: 'personal',
    section: 'teams',
  });
});
