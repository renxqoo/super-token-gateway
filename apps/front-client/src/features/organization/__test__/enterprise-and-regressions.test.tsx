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

function seedEnterpriseWorkspace(role: OrgRole, currency = 'CNY') {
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
          name: `Acme ${currency} Wallet`,
          currency,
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
      currency,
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

  it.each([
    {
      period: 'DAILY',
      label: '按天',
      currency: 'CNY',
      limit: 100,
      spent: 25,
      reserved: 0,
      remaining: 75,
    },
    {
      period: 'MONTHLY',
      label: '按月',
      currency: 'USD',
      limit: 81,
      spent: 56,
      reserved: 25,
      remaining: 0,
    },
    {
      period: 'LIFETIME',
      label: '总计',
      currency: 'USD',
      limit: null,
      spent: 12,
      reserved: 7,
      remaining: null,
    },
  ] as const)(
    'symptom: KeySpendSheet misreports the $period spend window, reserved funds or remaining $currency limit',
    async ({ period, label, currency, limit, spent, reserved, remaining }) => {
      seedEnterpriseWorkspace('OWNER', currency)
      function atoms(amount: number) {
        return String(BigInt(amount) * 10n ** 18n)
      }
      const limitAtoms = limit === null ? null : atoms(limit)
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
              spendLimitAtoms: limitAtoms,
              spendLimitWindow: period,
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
            currency,
            spend_limit_window: period,
            spend_window_start:
              period === 'LIFETIME'
                ? null
                : period === 'MONTHLY'
                  ? '2026-12-01T00:00:00.000Z'
                  : '2026-12-03T00:00:00.000Z',
            spent_atoms: atoms(spent),
            spent_decimal: String(spent),
            reserved_atoms: atoms(reserved),
            reserved_decimal: String(reserved),
            spend_limit_atoms: limitAtoms,
            spend_limit_decimal: limit?.toString() ?? null,
            remaining_atoms: remaining === null ? null : atoms(remaining),
            remaining_decimal: remaining?.toString() ?? null,
          },
        })
      )

      const { screen } = await renderApp('/api-keys')
      await expect.element(screen.getByText('Enterprise Key')).toBeVisible()
      await userEvent.click(screen.getByRole('button', { name: '更多操作' }))
      await userEvent.click(screen.getByRole('menuitem', { name: '查看消费' }))
      const sheet = screen.getByRole('dialog', { name: /消费统计/ })
      await expect
        .element(sheet.getByText(label, { exact: true }))
        .toBeVisible()
      for (const [field, amount] of [
        ['当前周期已用', spent],
        ['预扣中', reserved],
        ['消费上限', limit],
        ['剩余可用额度', remaining],
      ] as const) {
        const value = amount === null ? '不限' : `${amount}\\.00\\s*${currency}`
        if (amount !== null)
          await expect
            .element(sheet.getByText(new RegExp(`^${value}$`)))
            .toBeVisible()
        await expect
          .element(sheet)
          .toHaveTextContent(new RegExp(`${field}\\s*${value}`))
      }
    }
  )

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
    await expect.element(screen.getByText('已收回')).toBeVisible()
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

  it('shows the original Key budget when the minimum reservation failed', async () => {
    seedEnterpriseWorkspace('OWNER')
    clientServer.on(`GET /billing-accounts/${acctId}/request-logs`, () => ({
      body: {
        items: [
          {
            request_id: 'reject-1',
            status: 402,
            error_code: 'key_spend_limit_exceeded',
            started_at: '2026-12-14T01:00:00Z',
            budget_rejection: {
              currency: 'CNY',
              requested_atoms: '20000000000000000000',
              minimum_atoms: '5000000000000000000',
              available_atoms: '4000000000000000000',
              requested_output_tokens: 20,
              minimum_output_tokens: 5,
              affordable_output_tokens: 4,
            },
          },
        ],
        next_cursor: null,
      },
    }))
    clientServer.on(`GET /billing-accounts/${acctId}/tasks`, () => ({
      body: { items: [] },
    }))
    const { screen } = await renderApp('/logs')
    await userEvent.click(screen.getByRole('button', { name: 'reject-1' }))
    await expect.element(screen.getByText('API Key 限额不足')).toBeVisible()
    await expect
      .element(screen.getByText(/最多可支持 4 个，最低要求为 5 个/))
      .toBeVisible()
    await expect.element(screen.getByText('最低预扣')).toBeVisible()
    await expect.element(screen.getByText('请求时可用')).toBeVisible()
  })

  it('shows pending money separately from the HTTP result without requesting a nonexistent charge', async () => {
    seedEnterpriseWorkspace('OWNER')
    clientServer.on(`GET /billing-accounts/${acctId}/request-logs`, () => ({
      body: {
        items: [
          {
            request_id: 'request-1',
            billing_request_id: 'billing-1',
            status: 200,
            started_at: '2026-12-14T01:00:00Z',
            billing_explanation: {
              hold_state: 'UNKNOWN',
              currency: 'CNY',
              reserved_atoms: '1500000000000000000',
              charged_atoms: null,
              released_atoms: '0',
              net_atoms: null,
              refunded_atoms: '0',
              delivery: 'completed',
              reason: 'usage_incomplete',
            },
          },
        ],
        next_cursor: null,
      },
    }))
    clientServer.on(`GET /billing-accounts/${acctId}/tasks`, () => ({
      body: { items: [] },
    }))
    const { screen } = await renderApp('/logs')
    await expect.element(screen.getByText('费用待核')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'request-1' }))
    await expect.element(screen.getByText('网关已写出')).toBeVisible()
    await expect.element(screen.getByText('仍冻结')).toBeVisible()
    await expect.element(screen.getByText(/计费用量不完整/)).toBeVisible()
    expect(
      clientServer.requestsTo(
        `GET /billing-accounts/${acctId}/charges/by-request/billing-1`
      )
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

  it.each([
    { role: 'FINANCE', amount: '', atoms: null, max: '5' },
    { role: 'FINANCE', amount: '0', atoms: '0', max: '1' },
    {
      role: 'FINANCE',
      amount: '1.25',
      atoms: '1250000000000000000',
      max: '1000',
    },
    {
      role: 'OWNER',
      amount: '1.25',
      atoms: '1250000000000000000',
      max: '1000',
    },
  ] as const)(
    'symptom: BillingPage sends disallowed account names or loses quota fields for $role with limit "$amount"',
    async ({ role, amount, atoms, max }) => {
      seedEnterpriseWorkspace(role)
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
      const name = screen.getByLabelText('计费账户名称')
      if (role === 'FINANCE') await expect.element(name).toBeDisabled()
      else await userEvent.fill(name, 'Renamed wallet')
      await userEvent.fill(
        screen.getByLabelText(/开发者单 Key 消费上限/),
        amount
      )
      await userEvent.fill(
        screen.getByLabelText(/开发者最多活跃 Key 数量/),
        max
      )
      await userEvent.click(screen.getByRole('button', { name: '保存设置' }))
      await vi.waitFor(() =>
        expect(
          clientServer.requestsTo(`PATCH /billing-accounts/${acctId}`)
        ).toHaveLength(1)
      )
      const sent = clientServer.requestsTo(
        `PATCH /billing-accounts/${acctId}`
      )[0]?.body as Record<string, unknown>
      expect(sent).toMatchObject({
        developer_key_spend_limit_atoms: atoms,
        developer_max_active_keys: Number(max),
      })
      if (role === 'FINANCE') expect('name' in sent).toBe(false)
      else expect(sent.name).toBe('Renamed wallet')
    }
  )

  it('hides member tables on personal workspace /organization and uses compact rename dialog', async () => {
    const personalOrgId = '20000000-0000-4000-8000-000000000091'
    const personalAcctId = '30000000-0000-4000-8000-000000000091'
    useAuthStore.getState().setSession(testSession)
    useWorkspaceStore.getState().setOrg(personalOrgId, personalAcctId)
    clientServer.on('GET /orgs', () => ({
      body: {
        items: [
          {
            id: personalOrgId,
            slug: 'alice-personal',
            name: 'Alice Personal',
            kind: 'PERSONAL',
            status: 'ACTIVE',
            role: 'OWNER',
            default_billing_account_id: personalAcctId,
            created_at: '2026-12-01T00:00:00.000Z',
          },
        ],
      },
    }))
    clientServer.on(`GET /orgs/${personalOrgId}`, () => ({
      body: {
        id: personalOrgId,
        slug: 'alice-personal',
        name: 'Alice Personal',
        kind: 'PERSONAL',
        status: 'ACTIVE',
        role: 'OWNER',
        default_billing_account_id: personalAcctId,
        created_at: '2026-12-01T00:00:00.000Z',
      },
    }))
    clientServer.on(`GET /orgs/${personalOrgId}/billing-accounts`, () => ({
      body: {
        items: [
          {
            id: personalAcctId,
            orgId: personalOrgId,
            name: 'Personal USD',
            currency: 'USD',
            rpm: 600,
            tpm: 1_000_000,
            concurrency: 20,
            developerKeySpendLimitAtoms: null,
            developerMaxActiveKeys: null,
            enabled: true,
            enterpriseManaged: false,
            createdAt: '2026-12-01T00:00:00.000Z',
            updatedAt: '2026-12-01T00:00:00.000Z',
          },
        ],
      },
    }))
    clientServer.on(`GET /billing-accounts/${personalAcctId}/wallet`, () => ({
      body: {
        billing_account_id: personalAcctId,
        currency: 'USD',
        available_atoms: '0',
        reserved_atoms: '0',
        spent_atoms: '0',
      },
    }))
    clientServer.on('GET /enterprise-applications', () => ({
      body: { items: [] },
    }))
    clientServer.on(`PATCH /orgs/${personalOrgId}`, ({ body }) => ({
      body: {
        id: personalOrgId,
        slug: 'alice-personal',
        name: (body as { name: string }).name,
        kind: 'PERSONAL',
        status: 'ACTIVE',
        role: 'OWNER',
        default_billing_account_id: personalAcctId,
        created_at: '2026-12-01T00:00:00.000Z',
      },
    }))

    const { screen } = await renderApp('/organization')
    await expect
      .element(
        screen.getByRole('tab', { name: '企业开通申请', selected: true })
      )
      .toBeVisible()
    expect(screen.getByRole('tab', { name: '成员与邀请' }).query()).toBeNull()
    expect(
      clientServer.requestsTo(`GET /orgs/${personalOrgId}/members`)
    ).toHaveLength(0)

    await userEvent.click(
      screen.getByRole('button', { name: '重命名工作空间' })
    )
    await userEvent.fill(screen.getByLabelText('工作空间名称'), 'Alice Lab')
    await userEvent.click(screen.getByRole('button', { name: '保存名称' }))
    await vi.waitFor(() =>
      expect(
        clientServer.requestsTo(`PATCH /orgs/${personalOrgId}`)
      ).toHaveLength(1)
    )
  })

  it('shows inline member quotas + quick grant, enterprise charge member filter, developer allocations tab, non-token model pricing, and Chinese read-only preferences', async () => {
    seedEnterpriseWorkspace('OWNER')
    const devMemberId = '60000000-0000-4000-8000-000000000077'
    clientServer.on(`GET /orgs/${orgId}/members`, () => ({
      body: {
        quota_currency: 'CNY',
        items: [
          {
            user_id: '70000000-0000-4000-8000-000000000077',
            member_id: devMemberId,
            email: 'alice-dev@acme.test',
            display_name: 'Alice Dev',
            role: 'DEVELOPER',
            joined_at: '2026-12-01T00:00:00.000Z',
            membership_active: true,
            quota: {
              available_atoms: '30000000000000000000',
              spent_atoms: '20000000000000000000',
              total_granted_atoms: '50000000000000000000',
            },
          },
        ],
        total: 1,
      },
    }))
    clientServer.on(`GET /orgs/${orgId}/invitations`, () => ({
      body: { items: [], total: 0 },
    }))
    clientServer.on(
      `GET /billing-accounts/${acctId}/member-allocations`,
      () => ({
        body: {
          currency: 'CNY',
          items: [
            {
              id: 'alloc-depleted-1',
              member_id: devMemberId,
              member_display_name: 'Alice Dev',
              member_email: 'alice-dev@acme.test',
              amount_atoms: '20000000000000000000',
              available_atoms: '0',
              spent_atoms: '20000000000000000000',
              status: 'ACTIVE',
              reason: '首月额度',
              expires_at: null,
              created_at: '2026-12-01T00:00:00.000Z',
            },
          ],
          total: 1,
        },
      })
    )
    clientServer.on(`GET /billing-accounts/${acctId}/charges`, () => ({
      body: {
        items: [
          {
            id: 'ch-ent-1',
            request_id: 'req-ent-1',
            model: 'gpt-5',
            operation: 'chat',
            outcome: 'SETTLED',
            currency: 'CNY',
            customer_atoms: '1000000000000000000',
            refunded_atoms: '0',
            net_customer_atoms: '1000000000000000000',
            member_id: devMemberId,
            member_name: 'Alice Dev',
            member_email: 'alice-dev@acme.test',
            created_at: '2026-12-02T00:00:00.000Z',
          },
        ],
        total: 1,
      },
    }))
    clientServer.on(`GET /billing-accounts/${acctId}/transactions`, () => ({
      body: { items: [], total: 0 },
    }))
    clientServer.on(`GET /billing-accounts/${acctId}/wallet`, () => ({
      body: {
        billing_account_id: acctId,
        currency: 'CNY',
        enterprise_managed: true,
        available_atoms: '500000000000000000000',
        assignable_atoms: '450000000000000000000',
        member_available_atoms: '50000000000000000000',
        member_reserved_atoms: '0',
        reserved_atoms: '0',
        spent_atoms: '20000000000000000000',
        lots: [
          {
            id: 'lot-pool-1',
            external_ref: 'wire-202612',
            kind: 'CASH',
            priority: 100,
            models: null,
            operations: null,
            expires_at: null,
            created_at: '2026-12-01T00:00:00.000Z',
            issued_atoms: '500000000000000000000',
            available_atoms: '450000000000000000000',
            reserved_atoms: '0',
            spent_atoms: '20000000000000000000',
            expired_atoms: '0',
            adjusted_atoms: '0',
          },
        ],
      },
    }))
    clientServer.on('GET /models', () => ({
      body: {
        items: [
          {
            name: 'image-pro',
            display_name: 'Image Pro',
            provider_brand: 'Mock',
            description: 'Per-request image model',
            capabilities: ['image'],
            context_length: null,
            max_output_tokens: null,
            operations: ['images'],
            tags: ['image'],
            pricing: {
              currency: 'USD',
              list_rates: {},
              effective_rates: {
                requests: {
                  numerator: '20000000000000000',
                  denominator: '1',
                },
              },
              override_applied: null,
            },
          },
        ],
        total: 1,
      },
    }))

    const { screen, router } = await renderApp('/organization')
    await expect
      .element(screen.getByText('成员额度', { exact: true }))
      .toBeVisible()
    await expect.element(screen.getByText(/30\.00\s*CNY/)).toBeVisible()
    expect(
      clientServer.requestsTo(`GET /orgs/${orgId}/members`)[0]?.params
    ).toMatchObject({ include_quotas: true, billing_account_id: acctId })

    await userEvent.click(screen.getByRole('tab', { name: '成员额度分配' }))
    await expect.element(screen.getByText('已用完')).toBeVisible()

    await router.navigate({ to: '/billing' })
    await expect.element(screen.getByText('企业资金与赠金批次')).toBeVisible()
    await expect
      .element(screen.getByText('归属成员', { exact: true }))
      .toBeVisible()
    await expect.element(screen.getByText('Alice Dev')).toBeVisible()

    await router.navigate({ to: '/models' })
    await expect.element(screen.getByText('按次计费')).toBeVisible()
    await expect.element(screen.getByText('0.02 USD/次')).toBeVisible()
  })

  it('shows developer personal allocations tab on /billing and Chinese read-only sort label on /preferences', async () => {
    seedEnterpriseWorkspace('DEVELOPER')
    clientServer.on(`GET /billing-accounts/${acctId}`, () => ({
      body: {
        id: acctId,
        orgId,
        name: 'Acme CNY Wallet',
        currency: 'CNY',
        enterpriseManaged: true,
        enabled: true,
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
    }))
    clientServer.on(`GET /billing-accounts/${acctId}/charges`, () => ({
      body: { items: [], total: 0 },
    }))
    clientServer.on(
      `GET /billing-accounts/${acctId}/member-allocations`,
      () => ({
        body: {
          currency: 'CNY',
          items: [
            {
              id: 'alloc-dev-1',
              member_id: '60000000-0000-4000-8000-000000000077',
              amount_atoms: '20000000000000000000',
              available_atoms: '0',
              spent_atoms: '20000000000000000000',
              status: 'ACTIVE',
              reason: '首月额度',
              expires_at: null,
              created_at: '2026-12-01T00:00:00.000Z',
            },
          ],
          total: 1,
        },
      })
    )
    clientServer.on(`GET /billing-accounts/${acctId}/preferences`, () => ({
      body: {
        billing_account_id: acctId,
        default_provider_sort: 'default',
        allowed_providers: [],
        ignored_providers: [],
        fallback_models: [],
        zdr_only: false,
        playground_presets: [],
        gateway_synced: true,
        updated_at: '2026-12-01T00:00:00.000Z',
      },
    }))

    const { screen, router } = await renderApp('/preferences')
    await expect
      .element(screen.getByText('网关默认（权重 + 健康）'))
      .toBeVisible()

    await router.navigate({ to: '/billing' })
    await userEvent.click(screen.getByRole('tab', { name: '我的额度分配' }))
    await expect.element(screen.getByText('首月额度')).toBeVisible()
    await expect.element(screen.getByText('已用完')).toBeVisible()
  })
})
