import type { Page } from '@playwright/test';
import { controlAuthTest } from './support/auth-control';
import { expect, test } from './support/browser-fixture';
import { signInForTest } from './support/login-auth-test-user';

const studio = {
  workspace_type: 'team',
  team_id: 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',
  name: 'Studio North',
  role: 'team_member',
  status: 'active',
};
const lab = {
  ...studio,
  team_id: 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb',
  name: 'Harbor Lab',
  role: 'team_leader',
};
const leadAccount = {
  member_id: 'cccccccc-cccc-4ccc-aaaa-cccccccccccc',
  role: 'team_leader',
  status: 'active',
  version: '1',
  account_provisioned: true,
  available_quota: '195000',
  used_quota: '375000',
};
const memberAccount = {
  ...leadAccount,
  member_id: 'cccccccc-cccc-4ccc-aaaa-cccccccccccd',
  role: 'team_member',
  available_quota: '0',
};
const firstPage = { page: 1, page_size: 20, has_more: false };
const pendingInvitation = {
  invitation_id: 'eeeeeeee-eeee-4eee-aaaa-eeeeeeeeeeee',
  team_id: studio.team_id,
  target_user_id: '19',
  status: 'pending',
  version: '1',
  created_at: '2026-11-20T00:00:00.000Z',
  expires_at: '2030-01-01T00:00:00.000Z',
};

const workspaceOnly = {
  funding: false,
  funding_history_read: false,
  member_account_read: false,
  invitations: false,
  usage: false,
};

for (const [membership, team] of [
  ['member', studio],
  ['multiple', lab],
] as const) {
  test(`the console entry defaults to the expected team for ${membership} memberships`, async ({
    page,
  }) => {
    const credentials = await signInForTest(page, '/console/keys');
    await controlAuthTest(page.request, credentials, { teamWorkspaces: membership });
    await page.goto('/console');

    await expect(page).toHaveURL(`/console/teams/${team.team_id}`);
    await expect(page.getByRole('main').getByRole('heading', { name: team.name })).toBeVisible();
  });
}

test('the console entry opens personal space for an account with no teams', async ({ page }) => {
  const credentials = await signInForTest(page, '/console/keys');
  await controlAuthTest(page.request, credentials, { teamWorkspaces: 'empty' });
  await page.goto('/console');

  await expect(page).toHaveURL('/console');
  const switcher = page.getByRole('button', { name: 'Switch workspace' });
  await expect(switcher).toContainText('Personal space');
  await switcher.click();
  await expect(
    page.getByRole('menu').getByText('You haven’t joined any teams yet.', { exact: true }),
  ).toBeVisible();
});

test('selecting personal space keeps the personal overview on refresh and sidebar navigation', async ({
  page,
}) => {
  const credentials = await signInForTest(page, '/console/keys');
  await controlAuthTest(page.request, credentials, { teamWorkspaces: 'member' });
  await page.goto(`/console/teams/${studio.team_id}`);

  const switcher = page.getByRole('button', { name: 'Switch workspace' });
  await expect(switcher).toContainText(studio.name);
  await switcher.click();
  await page.getByRole('menuitem', { name: 'Personal space', exact: true }).click();
  await expect(page).toHaveURL('/console?workspace=personal');
  await page.reload();
  await expect(switcher).toContainText('Personal space');
  const nav = page.getByRole('navigation', { name: 'Workspace navigation', exact: true });
  await nav.getByRole('link', { name: 'API keys', exact: true }).click();
  await expect(page).toHaveURL('/console/keys');
  await nav.getByRole('link', { name: 'Overview', exact: true }).click();
  await expect(page).toHaveURL('/console?workspace=personal');
  await expect(switcher).toContainText('Personal space');
});

async function installTeamReads(
  page: Page,
  teams: (typeof studio)[],
  {
    received = [],
    capabilityOverrides = {},
  }: {
    received?: (typeof pendingInvitation)[];
    capabilityOverrides?: Partial<typeof workspaceOnly>;
  } = {},
) {
  await page.route('**/api/console/teams/capabilities**', (route) =>
    route.fulfill({
      json: {
        ok: true,
        data: {
          enabled: true,
          workspace_read: true,
          funding: true,
          funding_history_read: true,
          member_account_read: true,
          invitations: true,
          key_management: true,
          enterprise_keys: true,
          enterprise_streaming: false,
          usage: true,
          ...capabilityOverrides,
        },
      },
    }),
  );
  await page.route('**/api/console/teams/workspaces**', (route) =>
    route.fulfill({
      json: {
        ok: true,
        data: {
          personal: { workspace_type: 'personal', team_id: null, role: 'owner' },
          teams_available: true,
          teams: { items: teams, page: 1, page_size: 20, has_more: false },
        },
      },
    }),
  );
  await page.route('**/api/console/teams/received**', (route) =>
    route.fulfill({
      json: {
        ok: true,
        data: {
          items: received,
          page: 1,
          page_size: 20,
          has_more: false,
        },
      },
    }),
  );
}

function teamFrom(url: string) {
  const id = new URL(url).searchParams.get('teamId');
  if (id === studio.team_id) return studio;
  if (id === lab.team_id) return lab;
  throw new Error('Unexpected team ID');
}

test('member overview shows scoped request charts and details on desktop and mobile', async ({
  page,
}) => {
  await installTeamReads(page, [studio]);
  await installTeamDetails(page);
  let fail = false;
  await page.route('**/api/console/teams/memberRequests?*', (route) => {
    const params = new URL(route.request().url()).searchParams;
    const start = params.get('start');
    const end = params.get('end');
    expect(params.get('teamId')).toBe(studio.team_id);
    const days = (Number(end) - Number(start)) / 86400;
    if (fail)
      return route.fulfill({ status: 503, json: { ok: false, error: { kind: 'network' } } });
    const pageData = Array.from({ length: days === 7 ? 100 : 0 }, (_, index) => ({
      request_id: `00000000-0000-4000-8000-${String(100 - index).padStart(12, '0')}`,
      team_id: studio.team_id,
      member_id: memberAccount.member_id,
      key_id: '11111111-1111-4111-8111-111111111111',
      model: index % 2 ? 'example/video' : 'example/text',
      state: index === 0 ? 'dispatched' : ['succeeded', 'settled'][index % 2],
      reserved_quota: '6000',
      charged_quota: index === 0 ? null : '5000',
      input_tokens: index % 2 || index === 0 ? null : '5',
      output_tokens: index % 2 || index === 0 ? null : '9',
      created_at: new Date((Number(end) - 60 * (index + 1)) * 1000).toISOString(),
      dispatched_at: null,
      finalized_at: null,
      quota_per_usd: '1000000',
    }));
    return route.fulfill({
      json: {
        ok: true,
        data: {
          team_id: studio.team_id,
          member_id: memberAccount.member_id,
          quota_per_usd: '1000000',
          timestamp_basis: 'request_created_at',
          start_timestamp: start,
          end_timestamp: end,
          items: pageData,
          page: 1,
          page_size: 100,
          has_more: pageData.length === 100,
        },
      },
    });
  });
  await signInForTest(page, `/console/teams/${studio.team_id}`);
  const activity = page.getByRole('region', { name: 'My request usage', exact: true });
  await expect(activity.getByText(/Only the 100 most recent requests/)).toBeVisible();
  const trend = activity.getByRole('region', { name: 'Request trends' });
  await expect(trend.getByRole('img', { name: 'Request trends' })).toBeVisible();
  await trend.getByRole('button', { name: 'Spend' }).click();
  await expect(trend.getByRole('button', { name: 'Spend' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  const recent = activity.getByRole('region', { name: 'Recent requests' });
  await expect(recent.getByRole('row').nth(1)).toContainText('example/text');
  await expect(recent.getByRole('row').nth(1)).toContainText('Pending confirmation');
  await recent.getByRole('button', { name: 'Next page' }).click();
  await expect(recent.getByRole('row').nth(1)).toContainText(
    '00000000-0000-4000-8000-000000000092',
  );
  const refreshEnd = Math.floor(Date.now() / 1000) + 5;
  await page.clock.setFixedTime(new Date(refreshEnd * 1000));
  await Promise.all([
    page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        url.pathname === '/api/console/teams/memberRequests' &&
        url.searchParams.get('end') === String(refreshEnd) &&
        response.ok()
      );
    }),
    activity.getByRole('button', { name: 'Refresh', exact: true }).click(),
  ]);
  await expect(trend.getByRole('button', { name: 'Spend' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(recent.getByRole('row').nth(1)).toContainText(
    '00000000-0000-4000-8000-000000000092',
  );

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(recent.getByRole('table')).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(390);

  fail = true;
  await activity.getByRole('button', { name: 'Last 30 days' }).click();
  await expect(activity.getByRole('alert')).toBeVisible();
  await expect(recent).toHaveCount(0);
  fail = false;
  await activity.getByRole('button', { name: 'Try again' }).click();
  await expect(activity.getByText('No usage in the selected period.')).toBeVisible();
  await expect(activity.getByRole('button', { name: 'Last 30 days' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

test('a team member sees and can page through their own request history on the billing page', async ({
  page,
}) => {
  await installTeamReads(page, [studio]);
  await installTeamDetails(page);
  const queries: Record<string, string>[] = [];
  const firstModel = 'example/billing-first-page';
  const lastModel = 'example/billing-last-page';
  await page.route('**/api/console/teams/memberRequests?*', (route) => {
    const query = Object.fromEntries(new URL(route.request().url()).searchParams);
    queries.push(query);
    const lastPage = query.page === '2';
    const items = Array.from({ length: lastPage ? 1 : 20 }, (_, index) => {
      const offset = lastPage ? 21 : index + 1;
      return {
        request_id: `00000000-0000-4000-8000-${String(offset).padStart(12, '0')}`,
        team_id: studio.team_id,
        member_id: memberAccount.member_id,
        key_id: null,
        model: lastPage ? lastModel : firstModel,
        state: 'settled',
        reserved_quota: '6000',
        charged_quota: '5000',
        input_tokens: '7',
        output_tokens: '13',
        created_at: new Date((Number(query.end) - offset * 60) * 1000).toISOString(),
        dispatched_at: null,
        finalized_at: null,
        quota_per_usd: '1000000',
      };
    });
    return route.fulfill({
      json: {
        ok: true,
        data: {
          team_id: studio.team_id,
          member_id: memberAccount.member_id,
          quota_per_usd: '1000000',
          timestamp_basis: 'request_created_at',
          start_timestamp: query.start,
          end_timestamp: query.end,
          items,
          page: lastPage ? 2 : 1,
          page_size: 20,
          has_more: !lastPage,
        },
      },
    });
  });

  await signInForTest(page, `/console/teams/${studio.team_id}/billing`);
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { name: 'Request history', exact: true })).toBeVisible();
  const firstPageRows = main.getByRole('cell', { name: firstModel, exact: true });
  await expect(firstPageRows).toHaveCount(20);
  await expect(main.getByRole('heading', { name: 'Credit history', exact: true })).toHaveCount(0);
  const [firstQuery] = queries;
  expect(firstQuery).toMatchObject({ teamId: studio.team_id, page: '1', size: '20' });
  expect(Number(firstQuery.end) - Number(firstQuery.start)).toBe(30 * 24 * 60 * 60);

  const next = main.getByRole('button', { name: 'Next page', exact: true });
  const previous = main.getByRole('button', { name: 'Previous page', exact: true });
  await expect(previous).toBeDisabled();
  await next.click();

  await expect(main.getByRole('cell', { name: lastModel, exact: true })).toBeVisible();
  await expect(firstPageRows).toHaveCount(0);
  await expect(previous).toBeEnabled();
  await expect(next).toBeDisabled();
  expect(queries).toContainEqual({ ...firstQuery, page: '2' });

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(main.getByRole('cell', { name: lastModel, exact: true })).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(390);
});

async function installTeamDetails(page: Page, members = [leadAccount, memberAccount]) {
  await page.route('**/api/console/teams/workspace?*', (route) =>
    route.fulfill({ json: { ok: true, data: teamFrom(route.request().url()) } }),
  );
  await page.route('**/api/console/teams/account?*', (route) => {
    const team = teamFrom(route.request().url());
    return route.fulfill({
      json: {
        ok: true,
        data: {
          team_id: team.team_id,
          team_status: 'active',
          team_version: '1',
          member_id: 'cccccccc-cccc-4ccc-aaaa-cccccccccccc',
          status: 'active',
          role: team.role,
          version: '1',
          account_provisioned: true,
          available_quota: team === studio ? '0' : '195000',
          used_quota: '375000',
          held_quota: '2647479',
          quota_per_usd: '1000000',
        },
      },
    });
  });
  await page.route('**/api/console/teams/funds?*', (route) =>
    route.fulfill({
      json: {
        ok: true,
        data: {
          team_id: lab.team_id,
          quota_per_usd: '1000000',
          pool_available_quota: '0',
          members_available_quota: '195000',
          total_available_quota: '195000',
          members_used_quota: '750000',
        },
      },
    }),
  );
  await page.route('**/api/console/teams/members?*', (route) =>
    route.fulfill({
      json: {
        ok: true,
        data: { team_id: lab.team_id, items: members, ...firstPage },
      },
    }),
  );
  await page.route('**/api/console/teams/invitations?*', (route) => {
    const team = teamFrom(route.request().url());
    return route.fulfill({
      json: {
        ok: true,
        data: {
          team_id: team.team_id,
          items: [{ ...pendingInvitation, team_id: team.team_id, target_user_id: '78' }],
          page: 1,
          page_size: 20,
          has_more: false,
        },
      },
    });
  });
  await page.route('**/api/console/teams/keys?*', (route) => {
    const team = teamFrom(route.request().url());
    return route.fulfill({
      json: {
        ok: true,
        data: {
          team_id: team.team_id,
          items: [
            {
              key_id: 'dddddddd-dddd-4ddd-aaaa-dddddddddddd',
              member_id: 'cccccccc-cccc-4ccc-aaaa-cccccccccccc',
              login_user_id: '19',
              team_id: team.team_id,
              name: team === studio ? 'Studio CI key' : 'Harbor deployment key',
              models: team === studio ? [] : ['test/fast'],
              expires_at: team === studio ? '0' : '1893456000',
              status: 'active',
              version: '1',
            },
          ],
          page: 1,
          page_size: 20,
          has_more: false,
        },
      },
    });
  });
}

test('team management hides the received invitations section after an empty read', async ({
  page,
}) => {
  await installTeamReads(page, []);
  const received = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/api/console/teams/received' && response.ok(),
  );
  await signInForTest(page, '/console/teams');
  await received;
  const nav = page.getByRole('navigation', { name: 'Workspace navigation', exact: true });
  const main = page.getByRole('main');
  await expect(nav.getByRole('link', { name: 'Team workspaces', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(
    main.getByRole('heading', { name: 'You haven’t joined any teams yet.' }),
  ).toBeVisible();
  await expect(main.getByRole('button', { name: 'Copy username' })).toBeVisible();
  await expect(main.getByText('-', { exact: true })).toHaveCount(0);
  await expect(main.getByRole('region', { name: 'Received invitations', exact: true })).toHaveCount(
    0,
  );
});

test('empty team management keeps the invitation username and copy action visible on narrow and RTL screens', async ({
  page,
}) => {
  await installTeamReads(page, []);
  const { username } = await signInForTest(page, '/zh/console/teams');
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { name: '尚未加入团队。' })).toBeVisible();
  await expect(main.getByText(username, { exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('team-empty.png') });
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(main.getByRole('button', { name: '复制用户名' })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await page.screenshot({ path: test.info().outputPath('team-mobile.png') });
  await page.goto('/ar/console/teams');
  await expect(main.getByRole('button', { name: 'نسخ اسم المستخدم' })).toBeInViewport();
  await expect(main.getByText(username, { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await page.screenshot({ path: test.info().outputPath('team-rtl.png') });
});

test('a received invitation read error offers retry until an empty list is confirmed', async ({
  page,
}) => {
  await installTeamReads(page, []);
  let fail = true;
  await page.route('**/api/console/teams/received**', (route) =>
    fail
      ? route.fulfill({ status: 503, json: { ok: false, error: { kind: 'network' } } })
      : route.fulfill({ json: { ok: true, data: { ...firstPage, items: [] } } }),
  );
  await signInForTest(page, '/console/teams');

  const main = page.getByRole('main');
  const invitations = main.getByRole('region', { name: 'Received invitations', exact: true });
  await expect(invitations.getByRole('alert')).toBeVisible();
  await expect(main.getByRole('button', { name: 'Copy username' })).toHaveCount(0);
  fail = false;
  await invitations.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(invitations).toHaveCount(0);
  await expect(main.getByRole('button', { name: 'Copy username' })).toBeVisible();
});

test('a recipient without a membership can open confirmation for a pending invitation', async ({
  page,
}) => {
  await installTeamReads(page, [], {
    received: [
      pendingInvitation,
      {
        ...pendingInvitation,
        invitation_id: 'ffffffff-ffff-4fff-aaaa-ffffffffffff',
        team_id: lab.team_id,
        status: 'expired',
        expires_at: '2026-11-27T00:00:00.000Z',
      },
    ],
  });
  await signInForTest(page, '/console/teams');

  const invitations = page.getByRole('region', { name: 'Received invitations', exact: true });
  const pending = invitations.getByRole('row').filter({ hasText: studio.team_id });
  const expired = invitations.getByRole('row').filter({ hasText: lab.team_id });
  await expect(pending.getByRole('cell', { name: 'Pending', exact: true })).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'You haven’t joined any teams yet.' }),
  ).toHaveCount(0);
  await expect(expired.getByRole('cell', { name: 'Expired', exact: true })).toBeVisible();
  await expect(expired.getByRole('button', { name: 'Accept invitation' })).toHaveCount(0);
  await pending.getByRole('button', { name: 'Accept invitation' }).click();
  const confirmation = page.getByRole('dialog', { name: 'Accept invitation' });
  await expect(confirmation.getByText(studio.team_id, { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(confirmation).toBeHidden();
  await expect(pending.getByRole('button', { name: 'Accept invitation' })).toBeFocused();
});

test('a team without available sections hides its tabs and unavailable message', async ({
  page,
}) => {
  await installTeamReads(page, [lab], { capabilityOverrides: workspaceOnly });
  await installTeamDetails(page);
  await signInForTest(page, '/console/teams');

  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { name: lab.name })).toBeVisible();
  await expect(main.getByRole('tablist')).toHaveCount(0);
  await expect(main.getByText('This team feature is unavailable.', { exact: true })).toHaveCount(0);
});

test('one available team section opens without a tab bar', async ({ page }) => {
  await installTeamReads(page, [lab], {
    capabilityOverrides: { ...workspaceOnly, invitations: true },
  });
  await installTeamDetails(page);
  await signInForTest(page, '/console/teams');

  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { name: lab.name })).toBeVisible();
  await expect(main.getByRole('tablist')).toHaveCount(0);
  await expect(main.getByRole('heading', { name: 'Sent invitations', exact: true })).toBeVisible();
  await expect(main.getByRole('button', { name: 'Send invitation', exact: true })).toBeVisible();
});

test('a leader-only team shows the leader row and invitation without the no-other-members notice', async ({
  page,
}) => {
  await installTeamReads(page, [lab]);
  await installTeamDetails(page, [leadAccount]);
  await signInForTest(page, `/zh/console/teams/${lab.team_id}/members`);

  const main = page.getByRole('main');
  await expect(main.getByRole('cell', { name: leadAccount.member_id, exact: true })).toBeVisible();
  await expect(main.getByText(/^暂无(其他)?成员。$/)).toHaveCount(0);
  await main.getByRole('button', { name: '发送邀请', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '发送邀请' })).toBeVisible();
});

test('members and credits shows the display name with its member ID', async ({ page }) => {
  const namedMember = { ...memberAccount, display_name: '林安' };
  await installTeamReads(page, [lab]);
  await installTeamDetails(page, [leadAccount, namedMember]);
  await signInForTest(page, `/zh/console/teams/${lab.team_id}/members`);

  const table = page.getByRole('main').getByRole('table');
  const memberRow = table.getByRole('row').filter({ hasText: memberAccount.member_id });
  await expect(memberRow.getByText('林安', { exact: true })).toBeVisible();
  await expect(memberRow.getByText(memberAccount.member_id, { exact: true })).toBeVisible();
  await expect(table.getByRole('cell', { name: leadAccount.member_id, exact: true })).toBeVisible();
});

test('sent invitations shows usernames and keeps IDs for legacy invitations', async ({ page }) => {
  await installTeamReads(page, [lab]);
  await installTeamDetails(page);
  const pending = { ...pendingInvitation, team_id: lab.team_id, target_user_id: '78' };
  const accepted = {
    ...pending,
    invitation_id: 'ffffffff-ffff-4fff-afff-ffffffffffff',
    target_user_id: '79',
    target_username: 'LiN𠮷',
    status: 'accepted',
    version: '2',
  };
  await page.route('**/api/console/teams/invitations?*', (route) =>
    route.fulfill({
      json: { ok: true, data: { team_id: lab.team_id, items: [pending, accepted], ...firstPage } },
    }),
  );
  await signInForTest(page, `/zh/console/teams/${lab.team_id}/members`);

  const main = page.getByRole('main');
  await main.getByRole('tab', { name: '已发邀请', exact: true }).click();
  const table = main.getByRole('table');
  const namedRow = table.getByRole('row').filter({ has: page.getByRole('cell', { name: '79' }) });
  await expect(namedRow.getByRole('cell', { name: 'LiN𠮷', exact: true })).toBeVisible();
  await expect(table.getByRole('columnheader', { name: '用户名', exact: true })).toBeVisible();
  const legacyRow = table.getByRole('row').filter({ has: page.getByRole('cell', { name: '78' }) });
  await expect(legacyRow.getByRole('cell', { name: '-', exact: true })).toBeVisible();
  await expect(legacyRow.getByRole('button', { name: '撤销邀请', exact: true })).toBeEnabled();
});

test('credit history shows member usernames alongside pool deductions', async ({ page }) => {
  await installTeamReads(page, [lab]);
  await installTeamDetails(page);
  const grant = {
    operation_id: pendingInvitation.invitation_id,
    team_id: lab.team_id,
    member_id: null,
    kind: 'grant',
    amount_quota: '250000',
    reference: 'Opening balance',
    created_at: pendingInvitation.created_at,
  };
  const allocation = {
    ...grant,
    operation_id: 'ffffffff-ffff-4fff-afff-ffffffffffff',
    member_id: memberAccount.member_id,
    member_username: 'LiN𠮷',
    kind: 'allocate',
    reference: 'Member budget',
  };
  const deduction = {
    ...grant,
    operation_id: 'dddddddd-dddd-4ddd-addd-dddddddddddd',
    kind: 'deduct',
    amount_quota: '125000',
    reference: 'Pool adjustment',
  };
  await page.route('**/api/console/teams/history?*', (route) =>
    route.fulfill({
      json: {
        ok: true,
        data: { team_id: lab.team_id, items: [deduction, grant, allocation], ...firstPage },
      },
    }),
  );
  await signInForTest(page, `/zh/console/teams/${lab.team_id}/billing`);

  const table = page.getByRole('main').getByRole('table');
  const allocationRow = table.getByRole('row').filter({ hasText: memberAccount.member_id });
  await expect(allocationRow.getByRole('cell', { name: 'LiN𠮷', exact: true })).toBeVisible();
  await expect(table.getByRole('columnheader', { name: '用户名', exact: true })).toBeVisible();
  const grantRow = table.getByRole('row').filter({ hasText: grant.reference });
  await expect(grantRow.getByRole('cell', { name: '-', exact: true })).toHaveCount(2);
  const deductionRow = table.getByRole('row').filter({ hasText: deduction.reference });
  await expect(deductionRow.getByRole('cell', { name: '扣减积分', exact: true })).toBeVisible();
  await page.getByRole('combobox', { name: '操作类型', exact: true }).click();
  await page.getByRole('option', { name: '扣减积分', exact: true }).click();
  await expect(deductionRow).toBeVisible();
  await expect(allocationRow).toHaveCount(0);
});

test('a draft team explains that provisioning is pending', async ({ page }) => {
  const draft = { ...lab, status: 'draft' };
  await installTeamReads(page, [draft], { capabilityOverrides: workspaceOnly });
  await page.route('**/api/console/teams/workspace?*', (route) =>
    route.fulfill({ json: { ok: true, data: draft } }),
  );
  await signInForTest(page, '/console/teams');

  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { name: lab.name })).toBeVisible();
  await expect(
    main.getByText('This team hasn’t been set up yet. Contact your platform administrator.'),
  ).toBeVisible();
  await expect(main.getByRole('tablist')).toHaveCount(0);
});

test('a frozen team retains available read-only credit history', async ({ page }) => {
  const frozen = { ...lab, status: 'suspended' };
  await installTeamReads(page, [frozen], {
    capabilityOverrides: {
      ...workspaceOnly,
      funding: true,
      funding_history_read: true,
      invitations: true,
    },
  });
  await page.route('**/api/console/teams/workspace?*', (route) =>
    route.fulfill({ json: { ok: true, data: frozen } }),
  );
  await page.route('**/api/console/teams/history?*', (route) =>
    route.fulfill({
      json: {
        ok: true,
        data: {
          team_id: lab.team_id,
          items: [
            {
              operation_id: pendingInvitation.invitation_id,
              team_id: lab.team_id,
              member_id: null,
              kind: 'grant',
              amount_quota: '250000',
              reference: 'Opening balance',
              created_at: pendingInvitation.created_at,
            },
          ],
          ...firstPage,
        },
      },
    }),
  );
  await signInForTest(page, '/console/teams');

  const main = page.getByRole('main');
  await expect(main.getByText('Frozen', { exact: true })).toBeVisible();
  await expect(main.getByRole('heading', { name: 'Credit history' })).toBeVisible();
  await expect(main.getByRole('cell', { name: 'Opening balance' })).toBeVisible();
  await expect(main.getByRole('button', { name: 'Send invitation', exact: true })).toHaveCount(0);
  await expect(main.getByRole('button', { name: 'Allocate credits', exact: true })).toHaveCount(0);
});

test('empty member, invitation and credit lists identify the missing records and retain available actions', async ({
  page,
}) => {
  await installTeamReads(page, [lab]);
  await installTeamDetails(page, []);
  for (const read of ['invitations', 'history']) {
    await page.route(`**/api/console/teams/${read}?*`, (route) =>
      route.fulfill({
        json: { ok: true, data: { team_id: lab.team_id, items: [], ...firstPage } },
      }),
    );
  }
  await signInForTest(page, '/console/teams');

  const main = page.getByRole('main');
  await expect(main.getByText('No members yet.', { exact: true })).toBeVisible();
  const tabs = main.getByRole('tablist', { name: 'Team navigation' });
  await tabs.getByRole('tab', { name: 'Sent invitations', exact: true }).click();
  await expect(main.getByText('No invitations sent yet.', { exact: true })).toBeVisible();
  await expect(main.getByRole('button', { name: 'Send invitation', exact: true })).toBeVisible();
  await tabs.getByRole('tab', { name: 'Credit history', exact: true }).click();
  await expect(main.getByText('No credit history yet.', { exact: true })).toBeVisible();
});

test('a member read failure is retryable and does not imply the team has no members', async ({
  page,
}) => {
  await installTeamReads(page, [lab]);
  await installTeamDetails(page, [leadAccount]);
  let fail = true;
  await page.route('**/api/console/teams/members?*', (route) =>
    fail
      ? route.fulfill({ status: 503, json: { ok: false, error: { kind: 'network' } } })
      : route.fulfill({
          json: { ok: true, data: { team_id: lab.team_id, items: [leadAccount], ...firstPage } },
        }),
  );
  await signInForTest(page, '/console/teams');

  const main = page.getByRole('main');
  const alert = main.getByRole('alert');
  await expect(alert).toContainText('Unable to connect');
  await expect(main.getByText('No members yet.', { exact: true })).toHaveCount(0);
  fail = false;
  await alert.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(main.getByRole('cell', { name: leadAccount.member_id, exact: true })).toBeVisible();
});

test('team usage with no records keeps the filters available', async ({ page }) => {
  await installTeamReads(page, [lab], { capabilityOverrides: { ...workspaceOnly, usage: true } });
  await installTeamDetails(page);
  await page.route('**/api/console/teams/usage?*', (route) => {
    const query = new URL(route.request().url()).searchParams;
    return route.fulfill({
      json: {
        ok: true,
        data: {
          team_id: lab.team_id,
          team_status: 'active',
          team_version: '1',
          start_timestamp: query.get('start'),
          end_timestamp: query.get('end'),
          quota_per_usd: '1000000',
          source: {
            name: 'enterprise_settlement_receipts',
            ledger: true,
            refunds_included: false,
            completeness: 'successful_dispatch_results_only',
          },
          summary: { record_count: '0', charged_quota: '0', input_tokens: '0', output_tokens: '0' },
          has_records: false,
          time_series: false,
          by_model: [],
          by_member: [],
        },
      },
    });
  });
  await signInForTest(page, '/console/teams');

  const main = page.getByRole('main');
  await expect(main.getByText('No usage in the selected period.', { exact: true })).toBeVisible();
  await expect(main.getByRole('button', { name: 'Apply', exact: true })).toBeVisible();
});

test('one page opens the managed team and changes its tabs when the user chooses another role', async ({
  page,
}) => {
  await installTeamReads(page, [studio, lab]);
  await installTeamDetails(page);
  await signInForTest(page, '/console?workspace=personal');
  const nav = page.getByRole('navigation', { name: 'Workspace navigation', exact: true });
  const header = page.getByRole('banner');
  const main = page.getByRole('main');
  await expect(header.getByRole('button', { name: 'Personal workspace' })).toHaveCount(0);
  await header.getByRole('button', { name: 'Personal account', exact: true }).click();
  await expect(
    page.getByRole('menuitem', { name: 'Received invitations', exact: true }),
  ).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: 'Sign out', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  const initialLinks = await nav.getByRole('link').allTextContents();
  expect(initialLinks[initialLinks.indexOf('Team workspaces') + 1]).toBe('Support');

  await nav.getByRole('link', { name: 'Team workspaces', exact: true }).click();
  await expect(main.getByRole('heading', { name: 'Team management' })).toBeVisible();
  const teamSelector = main.getByRole('complementary', { name: 'Team management' });
  const leaderTeam = teamSelector.getByRole('button', { name: /Harbor Lab.*Team leader/ });
  const memberTeam = teamSelector.getByRole('button', { name: /Studio North.*Team member/ });
  await expect(leaderTeam).toHaveAttribute('aria-pressed', 'true');
  await expect(main.getByRole('heading', { name: lab.name })).toBeVisible();
  const teamNav = main.getByRole('tablist', { name: 'Team navigation' });
  await expect(
    teamNav.getByRole('tab', { name: 'Members and credits', exact: true }),
  ).toHaveAttribute('aria-selected', 'true');
  await expect(
    main.getByRole('cell', { name: memberAccount.member_id, exact: true }),
  ).toBeVisible();
  await expect(teamNav.getByRole('tab', { name: 'My credits', exact: true })).toBeVisible();
  await expect(teamNav.getByRole('tab', { name: 'Team usage', exact: true })).toBeVisible();
  await expect(teamNav.getByRole('tab', { name: 'Credit history', exact: true })).toBeVisible();
  await teamNav.getByRole('tab', { name: 'Sent invitations', exact: true }).click();
  await main.getByRole('button', { name: 'Send invitation', exact: true }).click();
  const inviteForm = page.getByRole('dialog', { name: 'Send invitation', exact: true });
  const username = inviteForm.getByRole('textbox', { name: 'Username', exact: true });
  await username.fill('Alice𠮷');
  await expect(username).toHaveValue('Alice𠮷');
  await expect(inviteForm.getByRole('textbox', { name: 'User ID', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(main.getByRole('button', { name: 'Send invitation', exact: true })).toBeFocused();
  const sent = main
    .getByRole('row')
    .filter({ has: page.getByRole('cell', { name: '78', exact: true }) });
  await expect(sent.getByRole('button', { name: 'Revoke invitation', exact: true })).toBeVisible();
  await expect(page).toHaveURL('/console/teams');

  await memberTeam.click();
  await expect(main.getByRole('heading', { name: studio.name })).toBeVisible();
  await expect(teamNav).toHaveCount(0);
  await expect(main.getByRole('heading', { name: 'My credits', exact: true })).toBeVisible();
  await expect(main.getByText('37.5000', { exact: true })).toBeVisible();
  await expect(main.getByText('Ask your team leader to allocate credits.')).toBeVisible();
  await expect(page).toHaveURL('/console/teams');
  expect(await nav.getByRole('link').allTextContents()).toEqual(initialLinks);
  await expect(nav.getByRole('link', { name: 'Usage', exact: true })).toHaveAttribute(
    'href',
    '/console/usage',
  );
  await expect(nav.getByRole('link', { name: 'Billing', exact: true })).toHaveAttribute(
    'href',
    '/console/billing',
  );
  await nav.getByRole('link', { name: 'Support', exact: true }).click();
  await expect(page).toHaveURL('/console/support');
  await expect(main.getByRole('heading', { name: 'Support', exact: true })).toBeVisible();
});

test('a single team opens the member’s credits directly on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installTeamReads(page, [studio]);
  await installTeamDetails(page);
  await signInForTest(page, '/console/teams');
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { name: studio.name })).toBeVisible();
  await expect(main.getByRole('complementary', { name: 'Team management' })).toHaveCount(0);
  await expect(main.getByText('37.5000', { exact: true })).toBeVisible();
  await expect(main.getByText('Reserved', { exact: true })).toBeVisible();
  await expect(main.getByText('264.7479', { exact: true })).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true);
});

test('personal API keys stay scoped to /console/keys while dedicated team key routes isolate each team', async ({
  page,
}) => {
  await installTeamReads(page, [studio, lab]);
  await installTeamDetails(page);
  await signInForTest(page, '/console/keys');
  const main = page.getByRole('main');
  await expect(main.getByRole('combobox', { name: 'Key owner' })).toHaveCount(0);
  await main.getByRole('button', { name: 'Create API key', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Create an API key' });
  await expect(form.getByRole('combobox', { name: 'Key owner' })).toHaveCount(0);
  await form.getByLabel('Key name').fill('Personal integration');
  await form.getByRole('button', { name: 'Create API key', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Your new key is ready' })).toBeVisible();

  await page.goto(`/console/teams/${studio.team_id}/keys`);
  const studioKey = main.getByRole('row').filter({ hasText: 'Studio CI key' });
  await expect(studioKey.getByRole('cell', { name: 'Studio CI key', exact: true })).toBeVisible();
  await expect(studioKey.getByRole('cell', { name: 'All models', exact: true })).toBeVisible();
  await expect(studioKey.getByRole('cell', { name: 'Never expires', exact: true })).toBeVisible();
  await expect(main.getByRole('cell', { name: 'Harbor deployment key', exact: true })).toHaveCount(
    0,
  );

  await page.goto(`/console/teams/${lab.team_id}/keys`);
  await expect(
    main.getByRole('cell', { name: 'Harbor deployment key', exact: true }),
  ).toBeVisible();
  await expect(main.getByRole('cell', { name: 'Studio CI key', exact: true })).toHaveCount(0);
});

test('team key page places the status by the team name and the create action at the top right', async ({
  page,
}) => {
  const workspace = { ...lab, name: 'OneAster Enterprise Integration Team' };
  await installTeamReads(page, [workspace]);
  await installTeamDetails(page);
  await page.route('**/api/console/teams/workspace?*', (route) =>
    route.fulfill({ json: { ok: true, data: workspace } }),
  );
  await page.route('**/api/console/key-models', (route) =>
    route.fulfill({ json: { ok: true, data: [{ id: 'gpt-luna', available: true }] } }),
  );
  await signInForTest(page, `/console/teams/${lab.team_id}/keys`);
  const main = page.getByRole('main');
  const create = main.getByRole('button', { name: 'Create API key', exact: true });
  const card = main.getByRole('region', { name: 'API integration', exact: true });
  await expect(create).toBeEnabled();
  await expect(card).toBeVisible();
  const heading = main.getByRole('heading', { name: workspace.name, exact: true });
  const status = main.locator('header').getByText('Active', { exact: true });
  await expect(status).toBeVisible();
  const [headingBox, statusBox, buttonBox, cardBox] = await Promise.all([
    heading.boundingBox(),
    status.boundingBox(),
    create.boundingBox(),
    card.boundingBox(),
  ]);
  if (!headingBox || !statusBox || !buttonBox || !cardBox)
    throw new Error('Expected the team title, status, create button, and API integration card');
  const statusGap = statusBox.x - (headingBox.x + headingBox.width);
  expect(statusGap).toBeGreaterThanOrEqual(0);
  expect(statusGap).toBeLessThanOrEqual(24);
  expect(statusBox.y + statusBox.height / 2).toBeCloseTo(headingBox.y + headingBox.height / 2, 0);
  expect(buttonBox.y + buttonBox.height).toBeLessThanOrEqual(cardBox.y);
  expect(buttonBox.x + buttonBox.width).toBeCloseTo(cardBox.x + cardBox.width, 0);

  await page.setViewportSize({ width: 320, height: 760 });
  const [narrowHeading, narrowStatus] = await Promise.all([
    heading.boundingBox(),
    status.boundingBox(),
  ]);
  if (!narrowHeading || !narrowStatus) throw new Error('Expected the team title and status');
  expect(narrowStatus.x).toBeGreaterThanOrEqual(narrowHeading.x + narrowHeading.width);
  expect(narrowStatus.y + narrowStatus.height / 2).toBeCloseTo(
    narrowHeading.y + narrowHeading.height / 2,
    0,
  );
  await create.click();
  const dialog = page.getByRole('dialog', { name: 'Create an API key' });
  await dialog.getByRole('button', { name: 'Create API key', exact: true }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Enter a key name.');
  await dialog.getByLabel('Key name').fill('Team deployment');
  await expect(dialog.getByRole('button', { name: 'Never', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  const submission = page.waitForRequest(
    (request) =>
      request.method() === 'POST' &&
      new URL(request.url()).pathname === `/console/teams/${lab.team_id}/keys`,
  );
  await dialog.getByRole('button', { name: 'Create API key', exact: true }).click();
  await submission;
  await expect(dialog.getByRole('alert')).toHaveText(
    'The request could not be completed. Please try again.',
  );
  await dialog.getByLabel('Key name').fill('x'.repeat(17000));
  await dialog.getByRole('button', { name: 'Create API key', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Create API key', exact: true })).toBeEnabled();
  await expect(dialog.getByRole('button', { name: 'Check operation' })).toHaveCount(0);
  const model = dialog.getByRole('checkbox', { name: 'gpt-luna' });
  await model.check();
  await expect(model).toBeChecked();
});

test('selected team read failures are retryable next to the team management heading', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await installTeamReads(page, [studio]);
  await page.route('**/api/console/teams/workspace?*', (route) =>
    route.fulfill({ status: 503, json: { ok: false, error: { kind: 'network' } } }),
  );
  await signInForTest(page, '/console/teams');
  await expect(page.getByRole('main').getByRole('alert')).toContainText('Unable to connect');
  await expect(
    page.getByRole('main').getByRole('button', { name: 'Try again', exact: true }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test('dedicated team workspace routes provide navigation, API integration card, usage reconciliation and CSV exports', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await installTeamReads(page, [studio, lab]);
  await installTeamDetails(page);
  await page.route('**/api/console/teams/usage?*', (route) => {
    const query = new URL(route.request().url()).searchParams;
    return route.fulfill({
      json: {
        ok: true,
        data: {
          team_id: lab.team_id,
          team_status: 'active',
          team_version: '1',
          start_timestamp: query.get('start'),
          end_timestamp: query.get('end'),
          quota_per_usd: '1000000',
          source: {
            name: 'enterprise_settlement_receipts',
            ledger: true,
            refunds_included: false,
            completeness: 'successful_dispatch_results_only',
          },
          summary: {
            record_count: '4',
            charged_quota: '25000',
            input_tokens: '1000',
            output_tokens: '250',
          },
          has_records: true,
          time_series: false,
          by_model: [
            {
              model: 'test/fast',
              record_count: '4',
              charged_quota: '25000',
              input_tokens: '1000',
              output_tokens: '250',
            },
          ],
          by_member: [
            {
              member_id: leadAccount.member_id,
              record_count: '4',
              charged_quota: '25000',
              input_tokens: '1000',
              output_tokens: '250',
            },
          ],
        },
      },
    });
  });

  await signInForTest(page, `/console/teams/${lab.team_id}`);
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { name: lab.name })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Workspace navigation', exact: true });
  await nav.getByRole('link', { name: 'Usage & reconciliation', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`^https?://[^/]+/console/teams/${lab.team_id}/usage$`));
  await expect(main.getByText('1,250').first()).toBeVisible();
  const memberExport = page.waitForEvent('download');
  await main.getByRole('button', { name: 'Export by member CSV', exact: true }).click();
  expect((await memberExport).suggestedFilename()).toMatch(
    /^oneaster_harbor-lab_by-member_\d{8}-\d{8}_(local|utc)\.csv$/,
  );

  await nav.getByRole('link', { name: 'API keys', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`^https?://[^/]+/console/teams/${lab.team_id}/keys$`));
  await expect(main.getByRole('region', { name: 'API integration', exact: true })).toBeVisible();
  await expect(
    main.getByRole('cell', { name: 'Harbor deployment key', exact: true }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test('a short workspace menu keeps both ends reachable without moving the page', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await installTeamReads(
    page,
    Array.from({ length: 20 }, (_, i) => ({
      ...studio,
      team_id: `aaaaaaaa-aaaa-4aaa-aaaa-${String(1 + i).padStart(12, '0')}`,
      name: `Workspace ${1 + i}`,
    })),
  );
  await signInForTest(page, '/console/keys');
  await page.getByRole('button', { name: 'Switch workspace' }).click();
  const menu = page.getByRole('menu');
  const last = menu.getByText('Workspace 20', { exact: true });
  await expect(last).toHaveCount(1);
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  await expect(menu).toBeInViewport({ ratio: 0.99 });
  const first = menu.getByText('Workspace 1', { exact: true });
  await first.scrollIntoViewIfNeeded();
  await expect(first).toBeInViewport();
});
