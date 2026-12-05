import { clientServer, testSession } from '@/test-utils/client-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { type OrgRole } from '@/api/orgs'
import { useAuthStore } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/client-server')
  return { clientApiOrigin: '', http }
})

const orgId = '20000000-0000-4000-8000-000000000009'
const acctId = '30000000-0000-4000-8000-000000000009'

function seedEnterpriseWorkspace(role: OrgRole) {
  useAuthStore.getState().setSession(testSession)
  useWorkspaceStore.getState().setOrg(orgId, acctId)
  clientServer.on('GET /orgs', () => ({
    body: {
      items: [
        {
          id: orgId,
          slug: 'acme-ent',
          name: 'Acme Enterprise',
          kind: 'ENTERPRISE',
          status: 'ACTIVE',
          role,
          default_billing_account_id: acctId,
          created_at: '2026-12-01T00:00:00.000Z',
        },
      ],
    },
  }))
  clientServer.on(`GET /orgs/${orgId}`, () => ({
    body: {
      id: orgId,
      slug: 'acme-ent',
      name: 'Acme Enterprise',
      kind: 'ENTERPRISE',
      status: 'ACTIVE',
      role,
      default_billing_account_id: acctId,
      created_at: '2026-12-01T00:00:00.000Z',
    },
  }))
  clientServer.on(`GET /orgs/${orgId}/billing-accounts`, () => ({
    body: {
      items: [
        {
          id: acctId,
          orgId,
          name: 'Acme CNY Wallet',
          currency: 'CNY',
          rpm: 1000,
          tpm: 2_000_000,
          concurrency: 50,
          developerKeySpendLimitAtoms: null,
          developerMaxActiveKeys: null,
          enabled: true,
          enterpriseManaged: true,
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:00.000Z',
        },
      ],
    },
  }))
  clientServer.on(`GET /billing-accounts/${acctId}/wallet`, () => ({
    body: {
      billing_account_id: acctId,
      currency: 'CNY',
      enterprise_managed: true,
      available_atoms: '500000000000000000000',
      assignable_atoms: '500000000000000000000',
      member_available_atoms: '100000000000000000000',
      member_reserved_atoms: '0',
      reserved_atoms: '0',
      spent_atoms: '0',
    },
  }))
}

beforeEach(() => {
  clientServer.reset()
  useAuthStore.getState().clear()
  useWorkspaceStore.getState().reset()
})

describe('front-client enterprise and bug regressions', () => {
  it('symptom: retrying an enterprise allocation after a lost receipt debits the wallet twice', async () => {
    seedEnterpriseWorkspace('OWNER')
    const memberId = '60000000-0000-4000-8000-000000000001'
    clientServer.on(`GET /orgs/${orgId}/members`, () => ({
      body: {
        items: [
          {
            user_id: '70000000-0000-4000-8000-000000000001',
            member_id: memberId,
            email: 'dev@acme.test',
            display_name: 'Bob Dev',
            role: 'DEVELOPER',
            membership_active: true,
          },
        ],
      },
    }))
    const allocationPath = `/billing-accounts/${acctId}/member-allocations`
    clientServer.on(`GET ${allocationPath}`, () => ({ body: { items: [] } }))
    const applied = new Map<string, bigint>()
    let loseReceipt = true
    clientServer.on(`POST ${allocationPath}`, ({ body }) => {
      const { operation_id, amount_atoms } = body as {
        operation_id: string
        amount_atoms: string
      }
      if (!applied.has(operation_id))
        applied.set(operation_id, BigInt(amount_atoms))
      if (loseReceipt) {
        loseReceipt = false
        return 'network-error'
      }
      return { status: 201, body: { operation_id, status: 'APPLIED' } }
    })

    const { screen, router } = await renderApp('/organization')
    await userEvent.click(screen.getByRole('tab', { name: '成员额度分配' }))
    const allocate = screen.getByRole('button', {
      name: '分配额度',
      exact: true,
    })
    const confirm = screen.getByRole('button', { name: '确认分配' })
    const reason = screen.getByRole('textbox', { name: '原因' })
    for (const [round, amount, expectedDebit] of [
      [1, '3', 3n * 10n ** 18n],
      [2, '5', 8n * 10n ** 18n],
      [3, '5', 13n * 10n ** 18n],
    ] as const) {
      loseReceipt = true
      await userEvent.click(allocate)
      await userEvent.fill(
        screen.getByRole('textbox', { name: '分配金额' }),
        amount
      )
      await userEvent.fill(reason, 'Quarterly allocation')
      await userEvent.click(confirm)
      await expect.poll(() => applied.size).toBe(round)
      await expect.element(confirm).toBeEnabled()
      if (round === 2) {
        await router.navigate({ to: '/usage' })
        await router.navigate({ to: '/organization' })
        await userEvent.click(screen.getByRole('tab', { name: '成员额度分配' }))
        await userEvent.click(allocate)
        await userEvent.fill(
          screen.getByRole('textbox', { name: '分配金额' }),
          amount
        )
        await userEvent.fill(reason, 'Quarterly allocation')
      }
      await userEvent.click(confirm)
      await expect.element(confirm).not.toBeInTheDocument()
      expect(applied.size).toBe(round)
      expect(
        [...applied.values()].reduce((total, atoms) => total + atoms, 0n)
      ).toBe(expectedDebit)
    }
  })

  it('symptom: a confirmed allocation reuses its ID when the same amount is allocated again', async () => {
    seedEnterpriseWorkspace('OWNER')
    const memberId = '60000000-0000-4000-8000-000000000002'
    clientServer.on(`GET /orgs/${orgId}/members`, () => ({
      body: {
        items: [
          {
            user_id: '70000000-0000-4000-8000-000000000002',
            member_id: memberId,
            email: 'allocation@acme.test',
            display_name: 'Allocation Developer',
            role: 'DEVELOPER',
            membership_active: true,
          },
        ],
      },
    }))
    const base = `/billing-accounts/${acctId}`
    const allocationPath = base + '/member-allocations'
    clientServer.on(`GET ${allocationPath}`, () => ({ body: { items: [] } }))
    const applied = new Set<string>()
    clientServer.on(`POST ${allocationPath}`, ({ body }) => {
      const { operation_id } = body as { operation_id: string }
      applied.add(operation_id)
      if (applied.size === 1) {
        clientServer.on(
          `GET ${base}/member-allocation-operations/${operation_id}`,
          () => ({
            body: { operation_id, status: 'APPLIED' },
          })
        )
        if (clientServer.requestsTo(`POST ${allocationPath}`).length === 1) {
          return {
            status: 202,
            body: { operation_id, status: 'PENDING_CONFIRMATION' },
          }
        }
      }
      return { status: 201, body: { operation_id, status: 'APPLIED' } }
    })

    const { screen } = await renderApp('/organization')
    await userEvent.click(screen.getByRole('tab', { name: '成员额度分配' }))
    const allocate = screen.getByRole('button', {
      name: '分配额度',
      exact: true,
    })
    const confirm = screen.getByRole('button', { name: '确认分配' })
    const allocateOnce = async () => {
      await userEvent.click(allocate)
      await userEvent.fill(
        screen.getByRole('textbox', { name: '分配金额' }),
        '3'
      )
      await userEvent.fill(
        screen.getByRole('textbox', { name: '原因' }),
        'Quarterly grant'
      )
      await userEvent.click(confirm)
      await expect.element(confirm).not.toBeInTheDocument()
    }
    await allocateOnce()
    await expect.element(screen.getByText(/"status":"APPLIED"/)).toBeVisible()
    await allocateOnce()
    expect(applied.size).toBe(2)
  })

  it('symptom: the member billing table hides the refunded amount and net charge', async () => {
    seedEnterpriseWorkspace('DEVELOPER')
    clientServer.on(`GET /billing-accounts/${acctId}`, () => ({ body: {} }))
    clientServer.on(`GET /billing-accounts/${acctId}/charges`, () => ({
      body: {
        items: [
          {
            id: 'member-charge',
            request_id: 'request-refunded',
            model: 'audit-gpt',
            operation: 'chat',
            outcome: 'SETTLED',
            currency: 'CNY',
            customer_atoms: '20000000000000000000',
            refunded_atoms: '8000000000000000000',
            net_customer_atoms: '12000000000000000000',
            created_at: '2026-12-03T00:00:00.000Z',
          },
        ],
        total: 1,
      },
    }))
    const { screen } = await renderApp('/billing')
    await userEvent.click(screen.getByRole('tab', { name: '消费明细' }))
    const charge = screen
      .getByRole('row')
      .filter({ hasText: 'request-refunded' })
    await expect.element(charge.getByText(/20\.00\s*CNY/)).toBeVisible()
    await expect.element(charge.getByText(/8\.00\s*CNY/)).toBeVisible()
    await expect.element(charge.getByText(/12\.00\s*CNY/)).toBeVisible()
  })

  it('symptom: KeySpendSheet read wrong field names instead of spend_limit_window/spend_limit_atoms/currency', async () => {
    seedEnterpriseWorkspace('OWNER')
    const keyId = '50000000-0000-4000-8000-000000000099'
    clientServer.on(`GET /orgs/${orgId}/members`, () => ({
      body: { items: [] },
    }))
    clientServer.on(`GET /billing-accounts/${acctId}/api-keys`, () => ({
      body: {
        items: [
          {
            id: keyId,
            billingAccountId: acctId,
            name: 'Enterprise Key',
            keyPrefix: 'sk-stg-ent',
            role: 'INVOKER',
            allowedCidrs: [],
            models: [],
            operations: [],
            rpm: null,
            tpm: null,
            tags: ['ent'],
            spendLimitAtoms: '100000000000000000000',
            spendLimitWindow: 'DAILY',
            enabled: true,
            expiresAt: null,
            revokedAt: null,
            syncStatus: 'SYNCED',
            createdAt: '2026-12-01T00:00:00.000Z',
            updatedAt: '2026-12-01T00:00:00.000Z',
          },
        ],
      },
    }))
    clientServer.on(
      `GET /billing-accounts/${acctId}/api-keys/${keyId}/spend`,
      () => ({
        body: {
          id: keyId,
          billing_account_id: acctId,
          currency: 'CNY',
          spend_limit_window: 'DAILY',
          spend_window_start: '2026-12-03T00:00:00.000Z',
          spent_atoms: '25000000000000000000',
          spent_decimal: '25',
          reserved_atoms: '0',
          reserved_decimal: '0',
          spend_limit_atoms: '100000000000000000000',
          spend_limit_decimal: '100',
          remaining_atoms: '75000000000000000000',
          remaining_decimal: '75',
        },
      })
    )

    const { screen } = await renderApp('/api-keys')
    await expect.element(screen.getByText('Enterprise Key')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '更多操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '查看消费' }))
    await expect.element(screen.getByText(/25\.00\s*CNY/)).toBeVisible()
    await expect.element(screen.getByText(/75\.00\s*CNY/)).toBeVisible()
  })

  it('symptom: a developer cannot create a key with the inherited account spend limit', async () => {
    seedEnterpriseWorkspace('DEVELOPER')
    const endpoint = `/billing-accounts/${acctId}/api-keys`
    clientServer.on(`GET ${endpoint}`, () => ({ body: { items: [] } }))
    clientServer.on(`POST ${endpoint}`, ({ body }) => {
      if (Object.hasOwn(body as object, 'spend_limit_atoms'))
        return {
          status: 403,
          body: { error: { message: 'Account spend limit is required' } },
        }
      return { status: 201, body: { key: 'sk-inherited-policy' } }
    })
    const { screen } = await renderApp('/api-keys')
    await userEvent.click(screen.getByRole('button', { name: '创建 API Key' }))
    await userEvent.fill(
      screen.getByRole('textbox', { name: '密钥名称' }),
      'Developer key'
    )
    await userEvent.click(screen.getByRole('button', { name: '创建密钥' }))
    await expect
      .element(screen.getByText('sk-inherited-policy', { exact: true }), {
        timeout: 1500,
      })
      .toBeVisible()
  })

  it('symptom: editing an API Key resends the unchanged Playground expiry and prevents disabling the key', async () => {
    seedEnterpriseWorkspace('OWNER')
    const endpoint = `/billing-accounts/${acctId}/api-keys`
    const key = {
      id: '50000000-0000-4000-8000-000000000042',
      billingAccountId: acctId,
      name: 'Temporary Playground key',
      keyPrefix: 'sk-stg-pg',
      role: 'INVOKER',
      allowedCidrs: [],
      models: [],
      operations: [],
      rpm: null,
      tpm: null,
      tags: ['playground'],
      spendLimitAtoms: null,
      spendLimitWindow: 'LIFETIME',
      enabled: true,
      expiresAt: '2030-12-01T00:30:12.345Z',
      revokedAt: null,
      syncStatus: 'SYNCED',
      createdAt: '2030-12-01T00:00:12.345Z',
      updatedAt: '2030-12-01T00:00:12.345Z',
    }
    clientServer.on(`GET ${endpoint}`, () => ({ body: { items: [key] } }))
    clientServer.on(`PATCH ${endpoint}/${key.id}`, ({ body }) => {
      const update = body as Record<string, unknown>
      if (Object.hasOwn(update, 'expires_at'))
        return { status: 409, body: { error: { code: 'key_expiry_managed' } } }
      if (update.enabled === false) key.enabled = false
      return { body: key }
    })
    const { screen } = await renderApp('/api-keys')
    await expect
      .element(screen.getByText(key.name, { exact: true }))
      .toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '更多操作' }))
    await userEvent.click(
      screen.getByRole('menuitem', { name: '编辑', exact: true })
    )
    await userEvent.click(screen.getByRole('switch', { name: '启用密钥' }))
    await userEvent.click(screen.getByRole('button', { name: '保存修改' }))
    await expect.poll(() => key.enabled).toBe(false)
  })

  it.each(['OWNER', 'ADMIN', 'DEVELOPER', 'VIEWER'] as const)(
    'symptom: routing preferences offer an unauthorized save action to %s',
    async (role) => {
      seedEnterpriseWorkspace(role)
      clientServer.on(`GET /billing-accounts/${acctId}/preferences`, () => ({
        body: {
          allowed_providers: ['allowed-provider'],
          ignored_providers: [],
          fallback_models: [],
          default_provider_sort: 'default',
          gateway_synced: true,
          zdr_only: false,
        },
      }))
      const { screen } = await renderApp('/preferences')
      await expect
        .element(screen.getByText('已同步至网关实时生效'))
        .toBeVisible()
      const save = screen.getByRole('button', { name: '保存并同步至网关' })
      if (role === 'OWNER' || role === 'ADMIN')
        await expect.element(save).toBeVisible()
      else await expect.element(save).not.toBeInTheDocument()
    }
  )

  it('symptom: MemberAllocations read granted_atoms/state and exposed Grant to ADMIN', async () => {
    seedEnterpriseWorkspace('OWNER')
    const memberId = '60000000-0000-4000-8000-000000000001'
    clientServer.on(`GET /orgs/${orgId}/members`, () => ({
      body: {
        items: [
          {
            user_id: '70000000-0000-4000-8000-000000000001',
            member_id: memberId,
            email: 'dev@acme.test',
            display_name: 'Bob Dev',
            role: 'DEVELOPER',
            joined_at: '2026-12-01T00:00:00.000Z',
            membership_active: true,
          },
        ],
      },
    }))
    clientServer.on(`GET /orgs/${orgId}/invitations`, () => ({
      body: { items: [] },
    }))
    clientServer.on('GET /enterprise-applications', () => ({
      body: { items: [] },
    }))
    clientServer.on(`GET /orgs/${orgId}/audit-logs`, () => ({
      body: { items: [] },
    }))
    clientServer.on(
      `GET /billing-accounts/${acctId}/member-allocations`,
      () => ({
        body: {
          currency: 'CNY',
          items: [
            {
              id: 'alloc-1',
              member_id: memberId,
              amount_atoms: '80000000000000000000',
              available_atoms: '60000000000000000000',
              reserved_atoms: '0',
              spent_atoms: '20000000000000000000',
              revoked_atoms: '0',
              expired_atoms: '0',
              status: 'ACTIVE',
              expires_at: null,
              created_at: '2026-12-01T00:00:00.000Z',
            },
            {
              id: 'alloc-2',
              member_id: memberId,
              amount_atoms: '30000000000000000000',
              available_atoms: '0',
              reserved_atoms: '0',
              spent_atoms: '0',
              revoked_atoms: '30000000000000000000',
              expired_atoms: '0',
              status: 'REVOKED',
              expires_at: null,
              created_at: '2026-12-01T00:00:00.000Z',
            },
          ],
        },
      })
    )

    const { screen } = await renderApp('/organization')
    await userEvent.click(screen.getByRole('tab', { name: '成员额度分配' }))
    await expect.element(screen.getByText(/80\.00\s*CNY/)).toBeVisible()
    await expect.element(screen.getByText(/60\.00\s*CNY/)).toBeVisible()
    await expect.element(screen.getByText('REVOKED')).toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: '收回额度' }))
      .toBeVisible()
  })

  it('symptom: UsagePage fired 403 by-member query for DEVELOPER and mismatched backend columns for OWNER', async () => {
    seedEnterpriseWorkspace('DEVELOPER')
    clientServer.on(`GET /billing-accounts/${acctId}/usage/summary`, () => ({
      body: {
        currency: 'CNY',
        request_count: 2,
        customer_atoms: '1000000000000000000',
        customer_decimal: '1',
        input_tokens: 100,
        output_tokens: 50,
        cached_input_tokens: 10,
        reasoning_tokens: 20,
      },
    }))
    clientServer.on(`GET /billing-accounts/${acctId}/usage/timeseries`, () => ({
      body: { granularity: 'day', currency: 'CNY', items: [] },
    }))
    clientServer.on(`GET /billing-accounts/${acctId}/usage/by-model`, () => ({
      body: { currency: 'CNY', items: [] },
    }))
    clientServer.on(`GET /billing-accounts/${acctId}/usage/by-key`, () => ({
      body: { currency: 'CNY', items: [] },
    }))

    const { screen } = await renderApp('/usage')
    await expect.element(screen.getByText(/1\.00\s*CNY/)).toBeVisible()
    expect(
      clientServer.requestsTo(`GET /billing-accounts/${acctId}/usage/by-member`)
    ).toHaveLength(0)
  })

  it('symptom: LogsPage read task.state instead of task.status and hid logs error state', async () => {
    seedEnterpriseWorkspace('OWNER')
    clientServer.on(`GET /billing-accounts/${acctId}/request-logs`, () => ({
      status: 500,
      body: {
        error: { code: 'internal_error', message: 'Gateway log unavailable' },
      },
    }))
    clientServer.on(`GET /billing-accounts/${acctId}/tasks`, () => ({
      body: {
        items: [
          {
            id: 'task-vid-1',
            request_id: 'req-vid-1',
            model: 'MiniMax-H3',
            operation: 'videos',
            status: 'SUCCEEDED',
            created_at: '2026-12-03T01:00:00.000Z',
          },
        ],
      },
    }))

    const { screen } = await renderApp('/logs')
    await expect
      .element(screen.getByText(/Gateway log unavailable/))
      .toBeVisible()
    await userEvent.click(screen.getByRole('tab', { name: '异步任务' }))
    await expect.element(screen.getByText('SUCCEEDED')).toBeVisible()
  })

  it('symptom: BillingPage sent name field for FINANCE role causing 403', async () => {
    seedEnterpriseWorkspace('FINANCE')
    clientServer.on(`GET /billing-accounts/${acctId}`, () => ({
      body: {
        id: acctId,
        orgId,
        name: 'Acme CNY Wallet',
        currency: 'CNY',
        rpm: 1000,
        tpm: 2_000_000,
        concurrency: 50,
        developerKeySpendLimitAtoms: null,
        developerMaxActiveKeys: 5,
        enabled: true,
        enterpriseManaged: true,
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
    }))
    clientServer.on(`GET /billing-accounts/${acctId}/charges`, () => ({
      body: { items: [] },
    }))
    clientServer.on(`GET /billing-accounts/${acctId}/transactions`, () => ({
      body: { items: [] },
    }))
    clientServer.on(`GET /orgs/${orgId}/billing-profile`, () => ({
      body: {
        org_id: orgId,
        legal_name: '',
        tax_id: '',
        billing_email: '',
        address_line1: '',
        city: '',
        country: '',
        updated_at: null,
      },
    }))
    clientServer.on(`PATCH /billing-accounts/${acctId}`, ({ body }) => ({
      body: {
        id: acctId,
        orgId,
        name: 'Acme CNY Wallet',
        currency: 'CNY',
        rpm: 1000,
        tpm: 2_000_000,
        concurrency: 50,
        developerKeySpendLimitAtoms:
          (body as Record<string, unknown>).developer_key_spend_limit_atoms ??
          null,
        developerMaxActiveKeys:
          (body as Record<string, unknown>).developer_max_active_keys ?? null,
        enabled: true,
        enterpriseManaged: true,
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-03T00:00:00.000Z',
      },
    }))

    const { screen } = await renderApp('/billing')
    await userEvent.click(screen.getByRole('tab', { name: '账户配额设置' }))
    await userEvent.click(screen.getByRole('button', { name: '保存设置' }))
    await vi.waitFor(() =>
      expect(
        clientServer.requestsTo(`PATCH /billing-accounts/${acctId}`)
      ).toHaveLength(1)
    )
    const sent = clientServer.requestsTo(`PATCH /billing-accounts/${acctId}`)[0]
      ?.body as Record<string, unknown>
    expect('name' in sent).toBe(false)
  })
})
