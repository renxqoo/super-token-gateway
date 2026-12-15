import { describe, expect, test, vi } from 'vitest';
import { isAccountId } from '../../../lib/validation';
import type { ConsoleRequest } from '../service/server';
import { createTopupPreviewService } from '../billing/server';
import { createKeysService } from '../keys/server';
import { createAnalyticsService } from '../analytics/server';
import { createTeamsService } from '../teams/server';

const enterpriseMe = {
  user: {
    id: '11111111-1111-4111-8111-111111111111',
    email: 'owner@acme.test',
    display_name: 'Owner',
  },
  organizations: [
    {
      org_id: '22222222-2222-4222-8222-222222222222',
      slug: 'personal',
      name: 'Personal',
      kind: 'PERSONAL',
      status: 'ACTIVE',
      role: 'OWNER',
      member_id: null,
      default_billing_account_id: '33333333-3333-4333-8333-333333333333',
      billing_currency: 'USD',
      enterprise_managed: false,
    },
    {
      org_id: '44444444-4444-4444-8444-444444444444',
      slug: 'acme',
      name: 'Acme Corp',
      kind: 'ENTERPRISE',
      status: 'ACTIVE',
      role: 'OWNER',
      member_id: '55555555-5555-4555-8555-555555555555',
      default_billing_account_id: '66666666-6666-4666-8666-666666666666',
      billing_currency: 'USD',
      enterprise_managed: true,
    },
  ],
};

describe('console-v2 live E2E regression guards', () => {
  test('accepts UUID and numeric account IDs and rejects malformed IDs', () => {
    expect(isAccountId('a9a1a244-ad42-42fb-895e-2bc9b9367fa8')).toBe(true);
    expect(isAccountId('42')).toBe(true);
    expect(isAccountId('0')).toBe(false);
    expect(isAccountId('not-an-id')).toBe(false);
  });

  test('maps camelCase keys, started_at request logs, NOWPayments net_settlement preview, and Enterprise wallet allocations', async () => {
    const capturedPosts: Array<{ path: string; body: unknown }> = [];
    const request = vi.fn<ConsoleRequest>().mockImplementation(({ path, method, body }) => {
      if (method === 'POST') capturedPosts.push({ path, body });
      if (path === '/api/v1/auth/me') return Promise.resolve({ ok: true, data: enterpriseMe });
      if (path === '/api/v1/billing/preview') {
        return Promise.resolve({
          ok: true,
          data: { base_amount_minor: 2500, checkout_amount_minor: 2500, fee_mode: 'deduct' },
        });
      }
      if (path.endsWith('/api-keys')) {
        return Promise.resolve({
          ok: true,
          data: {
            total: 1,
            items: [
              {
                id: 'cfc7303f-cc5a-4e68-98a2-f361a38ab3ba',
                name: 'Starter Key',
                keyPrefix: 'sk_uKqUECjaN',
                enabled: true,
                models: ['gpt-4o'],
                createdAt: '2026-12-14T19:00:38.395Z',
                spent_atoms: '750000000000000',
              },
            ],
          },
        });
      }
      if (path.endsWith('/request-logs')) {
        return Promise.resolve({
          ok: true,
          data: {
            items: [
              {
                request_id: '01a275ed-a586-7752-885f-951315dcc65d',
                model: 'gpt-4o',
                started_at: '2026-12-14T19:00:38.406Z',
                duration_ms: 54,
                billing_explanation: { net_atoms: '750000000000000' },
              },
            ],
          },
        });
      }
      if (path.endsWith('/wallet')) {
        return Promise.resolve({
          ok: true,
          data: {
            assignable_atoms: '150000000000000000000',
            member_available_atoms: '50000000000000000000',
            member_spent_atoms: '0',
            self_member_available_atoms: '25000000000000000000',
            self_member_spent_atoms: '0',
            self_member_reserved_atoms: '0',
          },
        });
      }
      if (path.endsWith('/member-allocations') && method === 'POST') {
        return Promise.resolve({ ok: true, data: { id: '88888888-8888-4888-8888-888888888888' } });
      }
      if (path.endsWith('/member-allocations')) {
        return Promise.resolve({
          ok: true,
          data: {
            items: [
              {
                id: '88888888-8888-4888-8888-888888888888',
                member_id: '55555555-5555-4555-8555-555555555555',
                amount_atoms: '25000000000000000000',
                available_atoms: '25000000000000000000',
                spent_atoms: '0',
                status: 'ACTIVE',
                created_at: '2026-12-14T19:20:00.000Z',
              },
            ],
          },
        });
      }
      if (path.endsWith('/members')) {
        return Promise.resolve({
          ok: true,
          data: {
            items: [
              {
                member_id: '55555555-5555-4555-8555-555555555555',
                email: 'owner@acme.test',
                display_name: 'Owner',
                role: 'OWNER',
              },
            ],
          },
        });
      }
      return Promise.resolve({ ok: true, data: { items: [], request_count: 0 } });
    });

    const keys = await createKeysService(request).list({ page: 1, size: 20 });
    expect(keys).toMatchObject({
      ok: true,
      data: {
        items: [
          {
            maskedKey: 'sk_uKqUECjaN••••••••••',
            createdAt: '2026-12-14T19:00:38.395Z',
            spentMicro: '750',
          },
        ],
      },
    });

    const analytics = await createAnalyticsService(request).load({
      from: '2026-12-10T00:00:00.000Z',
      to: '2026-12-15T00:00:00.000Z',
      page: 1,
      size: 20,
    });
    expect(analytics).toMatchObject({
      ok: true,
      data: {
        total: '1',
        totals: { requests: '1', chargeMicro: '750' },
        items: [{ id: '01a275ed-a586-7752-885f-951315dcc65d', chargeMicro: '750' }],
      },
    });

    const preview = await createTopupPreviewService(request).preview({
      amountUsdCents: '2500',
      payCurrency: 'usdttrc20',
      providers: ['stripe', 'nowpayments'],
    });
    expect(preview).toMatchObject({
      ok: true,
      data: {
        methods: {
          stripe: {
            ok: true,
            data: { discountRatio: '1.0000', expectedCredits: '2500.0000', feeUsdCents: null },
          },
          nowpayments: {
            ok: true,
            data: {
              discountRatio: '1.0000',
              expectedCredits: '2500.0000',
              creditBasis: 'net_settlement',
              feeMode: 'deduct',
            },
          },
        },
      },
    });

    const teams = createTeamsService(request);
    expect(
      await teams.read('funds', { teamId: '44444444-4444-4444-8444-444444444444' }),
    ).toMatchObject({
      ok: true,
      data: { pool_available_quota: '150000000', members_available_quota: '50000000' },
    });
    expect(
      await teams.read('members', { teamId: '44444444-4444-4444-8444-444444444444' }),
    ).toMatchObject({
      ok: true,
      data: { items: [{ available_quota: '25000000' }] },
    });
    const alloc = await teams.write({
      kind: 'allocate',
      teamId: '44444444-4444-4444-8444-444444444444',
      operationId: '99999999-9999-4999-8999-999999999999',
      memberId: '55555555-5555-4555-8555-555555555555',
      amount: '2500.0000',
      reference: 'Monthly budget',
    });
    expect(alloc.ok).toBe(true);
    expect(capturedPosts[0]).toEqual({
      path: '/api/v1/billing-accounts/66666666-6666-4666-8666-666666666666/member-allocations',
      body: {
        operation_id: '99999999-9999-4999-8999-999999999999',
        member_id: '55555555-5555-4555-8555-555555555555',
        amount_atoms: '25000000000000000000',
        expires_at: null,
        reason: 'Monthly budget',
      },
    });
  });
});
