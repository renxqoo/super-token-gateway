import { describe, expect, test, vi } from 'vitest';
import {
  atomsToMicroCredits,
  atomsToUsdCents,
  microCreditsToAtoms,
} from '../../../lib/console-api/atoms';
import type { ConsoleRequest } from '../service/server';
import { createBillingService, createPaymentService, createStripeService } from '../billing/server';
import { createKeysService } from '../keys/server';
import { createAnalyticsService } from '../analytics/server';
import { createTeamsService } from '../teams/server';
import { createSupportService } from '../support/server';

const personalMe = {
  user: {
    id: '11111111-1111-4111-8111-111111111111',
    email: 'dev@example.com',
    display_name: 'Dev User',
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
      billing_currency: 'POINTS',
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

describe('console-api atoms conversion', () => {
  test('converts POINTS and USD atoms to microCredits and back losslessly', () => {
    expect(atomsToMicroCredits('100000000000000000000', 'POINTS')).toBe('1000000');
    expect(microCreditsToAtoms('1000000', 'POINTS')).toBe('100000000000000000000');
    expect(atomsToMicroCredits('1000000000000000000', 'USD')).toBe('1000000');
    expect(microCreditsToAtoms('1000000', 'USD')).toBe('1000000000000000000');
    expect(atomsToUsdCents('500000000000000000000', 'POINTS')).toBe(500);
  });
});

describe('console-api billing, dynamic payment methods, ledger, and invoices', () => {
  test('reads Stripe sub-method toggles and NOWPayments capabilities from /api/v1/billing/payment-capabilities', async () => {
    const request = vi.fn<ConsoleRequest>().mockResolvedValue({
      ok: true,
      data: {
        stripe: {
          enabled: true,
          min_amount_minor: 500,
          max_amount_minor: 50000,
          methods: {
            card: true,
            wechat_pay: true,
            alipay: false,
            google_pay: true,
            apple_pay: false,
            paypal: false,
          },
        },
        nowpayments: {
          enabled: true,
          min_amount_minor: 1500,
          max_amount_minor: 200000,
          currencies: ['usdttrc20', 'usdcsol'],
        },
      },
    });
    const stripeCaps = await createStripeService(request).capabilities();
    expect(stripeCaps).toEqual({
      ok: true,
      data: {
        enabled: true,
        minQuantity: 5,
        maxQuantity: 500,
        methods: {
          card: true,
          wechat_pay: true,
          alipay: false,
          google_pay: true,
          apple_pay: false,
          paypal: false,
        },
      },
    });
    const nowCaps = await createPaymentService(request).capabilities();
    expect(nowCaps).toMatchObject({
      ok: true,
      data: {
        enabled: true,
        minAmountUsdCents: '1500',
        maxAmountUsdCents: '200000',
        defaultPayCurrency: 'usdttrc20',
      },
    });
  });

  test('reads wallet, ledger transactions, and persistent invoices', async () => {
    const request = vi.fn<ConsoleRequest>().mockImplementation(({ path }) => {
      if (path === '/api/v1/auth/me') return Promise.resolve({ ok: true, data: personalMe });
      if (path.endsWith('/wallet')) {
        return Promise.resolve({
          ok: true,
          data: { available_atoms: '5000000000000000000000' },
        });
      }
      if (path.endsWith('/transactions')) {
        return Promise.resolve({
          ok: true,
          data: {
            total: 1,
            items: [
              {
                id: 'tx-1',
                kind: 'CREDIT',
                amount_atoms: '1000000000000000000000',
                reason: 'Topup',
                created_at: '2026-12-01T00:00:00.000Z',
              },
            ],
          },
        });
      }
      return Promise.resolve({
        ok: true,
        data: {
          items: [
            {
              id: 'inv-1',
              invoice_number: 'INV-2026-0001',
              legal_name: 'Acme Ltd',
              tax_id: 'US-123',
              billing_email: 'finance@acme.test',
              amount_minor: 5000,
              currency: 'USD',
              status: 'ISSUED',
              created_at: '2026-12-01T00:00:00.000Z',
            },
          ],
        },
      });
    });
    const billing = createBillingService(request);
    expect(await billing.wallet()).toEqual({
      ok: true,
      data: { userId: personalMe.user.id, balanceMicro: '50000000' },
    });
    expect(await billing.ledger({ page: 1, size: 20 })).toMatchObject({
      ok: true,
      data: { total: '1', items: [{ id: 'tx-1', event: 'credit', balanceDeltaMicro: '10000000' }] },
    });
    expect(await billing.listInvoices()).toMatchObject({
      ok: true,
      data: [{ id: 'inv-1', invoiceNumber: 'INV-2026-0001', company: 'Acme Ltd', state: 'ISSUED' }],
    });
  });
});

describe('console-api keys, analytics, teams, and support adapters', () => {
  test('lists keys with spend, analytics summary, enterprise workspaces, and support tickets', async () => {
    const request = vi.fn<ConsoleRequest>().mockImplementation(({ path }) => {
      if (path === '/api/v1/auth/me') return Promise.resolve({ ok: true, data: personalMe });
      if (path.endsWith('/api-keys')) {
        return Promise.resolve({
          ok: true,
          data: {
            total: 1,
            items: [
              {
                id: '77777777-7777-4777-8777-777777777777',
                name: 'Prod Key',
                key_prefix: 'sk-stg',
                enabled: true,
                models: ['gpt-4o'],
                spent_atoms: '250000000000000000000',
                spend_limit_atoms: '1000000000000000000000',
                created_at: '2026-12-01T00:00:00.000Z',
              },
            ],
          },
        });
      }
      if (path.endsWith('/usage/summary')) {
        return Promise.resolve({
          ok: true,
          data: {
            request_count: 5,
            input_tokens: 1000,
            output_tokens: 500,
            customer_atoms: '100000000000000000000',
          },
        });
      }
      if (
        path.endsWith('/usage/timeseries') ||
        path.endsWith('/usage/by-model') ||
        path.endsWith('/request-logs')
      ) {
        return Promise.resolve({ ok: true, data: { items: [], total: 0 } });
      }
      if (path === '/api/v1/support/capabilities') {
        return Promise.resolve({
          ok: true,
          data: { enabled: true, max_attachment_bytes: 5242880 },
        });
      }
      return Promise.resolve({ ok: true, data: { items: [], total: 0 } });
    });

    const keys = await createKeysService(request).list({ page: 1, size: 20, status: 'active' });
    expect(keys).toMatchObject({
      ok: true,
      data: {
        total: '1',
        items: [
          { name: 'Prod Key', spentMicro: '2500000', budgetMicro: '10000000', status: 'active' },
        ],
      },
    });

    const analytics = await createAnalyticsService(request).load({
      from: '2026-12-01T00:00:00Z',
      to: '2026-12-02T00:00:00Z',
      page: 1,
      size: 20,
    });
    expect(analytics).toMatchObject({
      ok: true,
      data: { totals: { requests: '5', chargeMicro: '1000000' } },
    });

    const workspaces = await createTeamsService(request).read('workspaces', { page: 1 });
    expect(workspaces).toMatchObject({
      ok: true,
      data: {
        teams: {
          items: [
            {
              team_id: '44444444-4444-4444-8444-444444444444',
              name: 'Acme Corp',
              role: 'team_leader',
            },
          ],
        },
      },
    });

    const boot = await createSupportService(request).bootstrap();
    expect(boot).toMatchObject({ ok: true, data: { capabilities: { enabled: true } } });
  });
});
