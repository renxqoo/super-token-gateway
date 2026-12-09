import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'
import { listSearch } from '@/lib/list-search'
import { usageRowsSchema } from '@/lib/pricing'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

beforeEach(() => {
  adminServer.reset()
  useAuthStore.getState().setSession(testSession)
})

describe('front-admin bug fix regressions', () => {
  it('coerces bare numeric query params in listSearch without dropping them', () => {
    const schema = listSearch('limit', 'min_age_days')
    expect(schema.parse({ limit: 200, min_age_days: 7 })).toEqual({
      limit: '200',
      min_age_days: '7',
    })
  })

  it('rejects mutually exclusive usage dimensions in usageRowsSchema', () => {
    const res = usageRowsSchema.safeParse([
      { dimension: 'cache_write_tokens', quantity: '10' },
      { dimension: 'cache_write_5m_tokens', quantity: '10' },
    ])
    expect(res.success).toBe(false)
  })

  it('symptom: hides billing link on request logs when billing_request_id is null', async () => {
    const failedId = '77777777-7777-4777-8777-777777777777'
    adminServer.on('GET /request-logs', () => ({
      body: {
        items: [
          {
            request_id: failedId,
            billing_request_id: null,
            billing_account_id: '88888888-8888-4888-8888-888888888888',
            api_key_id: null,
            api_key_name: null,
            request_user: null,
            started_at: '2026-12-02T03:51:44.000Z',
            duration_ms: 15,
            model: 'gpt-4o',
            operation: 'chat',
            status: 400,
            channel: null,
            error_code: 'validation_error',
            error_message: 'bad request',
            attempts: [],
          },
        ],
        next_cursor: null,
      },
    }))
    const { screen } = await renderApp('/request-logs')
    await userEvent.click(
      screen.getByRole('button', { name: failedId, exact: true })
    )
    const detail = screen.getByRole('dialog', { name: '请求日志详情' })
    await expect.element(detail).toBeVisible()
    await expect
      .element(detail.getByRole('link', { name: '查看请求账务' }))
      .not.toBeInTheDocument()
  })
})

describe('front-admin parity pages', () => {
  it('separates current, scheduled and historical rates even when the same pair has several open versions', async () => {
    const rate = (id: string, from: string, numerator: string) => ({
      id,
      base_currency: 'USD',
      quote_currency: 'CNY',
      rate_numerator: numerator,
      rate_denominator: '1',
      effective_from: from,
      effective_to: null,
    })
    const items = [
      rate('old', '2000-01-01T00:00:00Z', '5'),
      rate('scheduled', '2100-01-01T00:00:00Z', '9'),
      {
        ...rate('cancelled', '2099-01-01T00:00:00Z', '8'),
        cancelled_at: '2001-01-01T00:00:00Z',
      },
      rate('current', '2002-01-01T00:00:00Z', '7'),
    ]
    adminServer.on('GET /fx-rates', () => ({ body: { items } }))
    adminServer.on('GET /currencies', () => ({ body: { items: [] } }))
    const { screen } = await renderApp('/fx-rates')
    const table = screen.getByRole('table')
    await expect.element(table.getByText('7', { exact: true })).toBeVisible()
    expect(table.getByRole('row').all()).toHaveLength(2)
    await userEvent.click(screen.getByRole('tab', { name: '待生效' }))
    await expect.element(table.getByText('9', { exact: true })).toBeVisible()
    await expect
      .element(table.getByRole('button', { name: '撤销预约' }))
      .toBeVisible()
    expect(table.getByRole('row').all()).toHaveLength(2)
    await userEvent.click(screen.getByRole('tab', { name: '历史版本' }))
    await expect.element(table.getByText('已被替代')).toBeVisible()
    await expect.element(table.getByText('已撤销')).toBeVisible()
    expect(table.getByRole('row').all()).toHaveLength(3)
  })

  it('creates FX rates with searchable currency options and rejects unlisted search text', async () => {
    const items = [
      {
        id: '11111111-1111-4111-8111-111111111111',
        base_currency: 'USD',
        quote_currency: 'CNY',
        rate_numerator: '725',
        rate_denominator: '100',
        effective_from: '2026-12-01T00:00:00.000Z',
        effective_to: null,
      },
    ]
    adminServer.on('GET /fx-rates', () => ({
      body: { items },
    }))
    adminServer.on('GET /currencies', () => ({
      body: {
        items: [
          { code: 'EUR', name: '欧元', symbol: '€' },
          { code: 'USD', name: '美元', symbol: '$' },
        ],
      },
    }))
    const submitted = {
      base_currency: 'EUR',
      quote_currency: 'USD',
      rate_numerator: '9',
      rate_denominator: '8',
      effective_from: new Date(2026, 11, 3, 12, 34).toISOString(),
    }
    adminServer.on('POST /fx-rates', ({ body }) => {
      const saved = {
        ...(body as typeof submitted),
        id: '55555555-5555-4555-8555-555555555555',
        effective_to: null,
      }
      items.push(saved)
      return { body: saved }
    })
    const { screen } = await renderApp('/fx-rates')
    await expect.element(screen.getByText('USD → CNY')).toBeVisible()
    await expect
      .element(screen.getByText('7.25', { exact: true }))
      .toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '新增汇率' }))
    const dialog = screen.getByRole('dialog', { name: '新增汇率版本' })
    const base = dialog.getByLabelText('基础币种')
    await userEvent.click(base)
    const search = screen.getByPlaceholder('搜索', { exact: true })
    await userEvent.fill(search, 'JPY')
    await expect.element(screen.getByText('没有匹配项')).toBeVisible()
    await userEvent.keyboard('{Enter}{Escape}')
    await expect.element(base).toHaveTextContent('请选择')
    expect(adminServer.requestsTo('POST /fx-rates')).toHaveLength(0)

    await userEvent.click(base)
    await userEvent.fill(search, '欧元')
    await userEvent.click(screen.getByRole('option', { name: 'EUR · 欧元' }))
    await userEvent.click(dialog.getByLabelText('目标币种'))
    await userEvent.fill(search, 'usd')
    await userEvent.click(screen.getByRole('option', { name: 'USD · 美元' }))
    await userEvent.fill(dialog.getByLabelText('生效时间'), '2026-12-03T12:34')
    const rate = dialog.getByLabelText('汇率', { exact: true })
    const save = dialog.getByRole('button', { name: '保存汇率' })
    await userEvent.fill(rate, '0')
    await userEvent.click(save)
    await expect.element(dialog.getByText('请输入大于 0 的汇率')).toBeVisible()
    expect(adminServer.requestsTo('POST /fx-rates')).toHaveLength(0)

    await userEvent.fill(rate, '1.125')
    await expect
      .element(dialog.getByText('填写 1 EUR 可兑换的 USD 数量。'))
      .toBeVisible()
    await userEvent.click(save)

    await expect.element(screen.getByText('EUR → USD')).toBeVisible()
    await expect
      .element(screen.getByText('1.125', { exact: true }))
      .toBeVisible()
    expect(adminServer.requestsTo('POST /fx-rates')).toEqual([
      expect.objectContaining({
        body: { ...submitted, id: expect.stringMatching(/^[0-9a-f-]{36}$/) },
      }),
    ])
  })

  it('lists platform API keys and supports emergency disable on /api-keys', async () => {
    const keyId = '22222222-2222-4222-8222-222222222222'
    adminServer.on('GET /api-keys', () => ({
      body: {
        items: [
          {
            id: keyId,
            billing_account_id: '33333333-3333-4333-8333-333333333333',
            billing_account_name: 'Acme Wallet',
            currency: 'USD',
            org_id: '44444444-4444-4444-8444-444444444444',
            name: 'Prod Key',
            key_prefix: 'sk_live_abc',
            role: 'DEVELOPER',
            models: ['gpt-4o'],
            operations: ['chat'],
            rpm: 120,
            tpm: 100000,
            tags: ['prod'],
            enabled: true,
            expires_at: null,
            revoked_at: null,
            spend_limit_atoms: null,
            spend_limit_window: 'MONTHLY',
            sync_status: 'SYNCED',
            created_at: '2026-12-01T00:00:00.000Z',
          },
        ],
        limit: 20,
        offset: 0,
      },
    }))
    adminServer.on(`PATCH /api-keys/${keyId}`, () => ({
      body: {
        id: keyId,
        name: 'Prod Key',
        enabled: false,
        sync_status: 'SYNCED',
      },
    }))
    const { screen } = await renderApp('/api-keys')
    await expect.element(screen.getByText('Prod Key')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '更多操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '停用' }))
    await userEvent.click(screen.getByRole('button', { name: '确认停用' }))
    await vi.waitFor(() =>
      expect(adminServer.requestsTo(`PATCH /api-keys/${keyId}`)).toHaveLength(1)
    )
    expect(adminServer.requestsTo(`PATCH /api-keys/${keyId}`)[0].body).toEqual({
      enabled: false,
    })
  })

  it('lists organizations and inspects live org detail on /enterprise-operations', async () => {
    const orgId = '55555555-5555-4555-8555-555555555555'
    adminServer.on('GET /orgs', () => ({
      body: {
        items: [
          {
            id: orgId,
            slug: 'acme-corp',
            name: 'Acme Corp',
            kind: 'ENTERPRISE',
            status: 'ACTIVE',
            owner_user_id: '66666666-6666-4666-8666-666666666666',
            inference_sync_pending: false,
            member_count: 3,
            billing_account_count: 1,
            enterprise_managed: true,
            created_at: '2026-12-01T00:00:00.000Z',
            updated_at: '2026-12-01T00:00:00.000Z',
          },
        ],
        limit: 50,
        offset: 0,
      },
    }))
    adminServer.on(`GET /orgs/${orgId}`, () => ({
      body: {
        id: orgId,
        slug: 'acme-corp',
        name: 'Acme Corp',
        kind: 'ENTERPRISE',
        status: 'ACTIVE',
        owner_user_id: '66666666-6666-4666-8666-666666666666',
        inference_sync_pending: false,
        member_count: 3,
        billing_account_count: 1,
        enterprise_managed: true,
        created_at: '2026-12-01T00:00:00.000Z',
        updated_at: '2026-12-01T00:00:00.000Z',
        billing_accounts: [],
      },
    }))
    adminServer.on(`GET /enterprise/organizations/${orgId}/migration`, () => ({
      status: 404,
      body: { error: { code: 'not_found', message: 'No migration' } },
    }))
    const { screen } = await renderApp('/enterprise-operations')
    await userEvent.click(screen.getByRole('button', { name: 'Acme Corp' }))
    await expect.element(screen.getByText('acme-corp')).toBeVisible()
  })

  it('symptom: enterprise operations enables redundant status toggles and destructive migration on active personal orgs', async () => {
    const personalId = '55555555-5555-4555-8555-555555555501'
    const activeEntId = '55555555-5555-4555-8555-555555555502'
    const syncingEntId = '55555555-5555-4555-8555-555555555503'
    const managedEntId = '55555555-5555-4555-8555-555555555504'
    const suspendedEntId = '55555555-5555-4555-8555-555555555505'
    const orgs = [
      {
        id: personalId,
        slug: 'alice-personal',
        name: 'Alice Workspace',
        kind: 'PERSONAL',
        status: 'ACTIVE',
        owner_user_id: '66666666-6666-4666-8666-666666666601',
        inference_sync_pending: false,
        member_count: 1,
        billing_account_count: 1,
        enterprise_managed: false,
        created_at: '2026-12-01T00:00:00.000Z',
        updated_at: '2026-12-01T00:00:00.000Z',
      },
      {
        id: activeEntId,
        slug: 'active-ent',
        name: 'Active Ent',
        kind: 'ENTERPRISE',
        status: 'ACTIVE',
        owner_user_id: '66666666-6666-4666-8666-666666666602',
        inference_sync_pending: false,
        member_count: 2,
        billing_account_count: 1,
        enterprise_managed: false,
        created_at: '2026-12-01T00:00:00.000Z',
        updated_at: '2026-12-01T00:00:00.000Z',
      },
      {
        id: syncingEntId,
        slug: 'syncing-ent',
        name: 'Syncing Ent',
        kind: 'ENTERPRISE',
        status: 'SUSPENDED',
        owner_user_id: '66666666-6666-4666-8666-666666666603',
        inference_sync_pending: true,
        member_count: 2,
        billing_account_count: 1,
        enterprise_managed: false,
        created_at: '2026-12-01T00:00:00.000Z',
        updated_at: '2026-12-01T00:00:00.000Z',
      },
      {
        id: managedEntId,
        slug: 'managed-ent',
        name: 'Managed Ent',
        kind: 'ENTERPRISE',
        status: 'SUSPENDED',
        owner_user_id: '66666666-6666-4666-8666-666666666604',
        inference_sync_pending: false,
        member_count: 2,
        billing_account_count: 1,
        enterprise_managed: true,
        created_at: '2026-12-01T00:00:00.000Z',
        updated_at: '2026-12-01T00:00:00.000Z',
      },
      {
        id: suspendedEntId,
        slug: 'suspended-ent',
        name: 'Suspended Ent',
        kind: 'ENTERPRISE',
        status: 'SUSPENDED',
        owner_user_id: '66666666-6666-4666-8666-666666666605',
        inference_sync_pending: false,
        member_count: 2,
        billing_account_count: 1,
        enterprise_managed: false,
        created_at: '2026-12-01T00:00:00.000Z',
        updated_at: '2026-12-01T00:00:00.000Z',
      },
    ]
    adminServer.on('GET /orgs', () => ({
      body: { items: orgs, limit: 50, offset: 0 },
    }))
    for (const org of orgs) {
      adminServer.on(`GET /orgs/${org.id}`, () => ({
        body: {
          ...org,
          billing_accounts: [
            {
              id: 'ba-1',
              name: 'Default',
              currency: 'USD',
              enabled: true,
              enterprise_managed: org.enterprise_managed,
            },
          ],
        },
      }))
      adminServer.on(`GET /enterprise-migrations/${org.id}`, () => ({
        status: 404,
        body: { error: { code: 'not_found', message: 'No migration' } },
      }))
    }

    const { screen } = await renderApp('/enterprise-operations')
    await expect
      .element(
        screen.getByRole('row', { name: /Alice Workspace/ }).getByText('个人')
      )
      .toBeVisible()

    await userEvent.click(
      screen.getByRole('button', { name: 'Alice Workspace' })
    )
    await expect
      .element(screen.getByRole('button', { name: '恢复组织' }))
      .toBeDisabled()
    await expect
      .element(screen.getByRole('button', { name: '停用组织' }))
      .toBeEnabled()
    expect(screen.getByRole('button', { name: '开始迁移' }).query()).toBeNull()
    await expect
      .element(screen.getByText(/仅企业组织支持企业迁移/))
      .toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: 'Active Ent' }))
    await expect
      .element(screen.getByText('请先停用该企业，待网关同步确认后再发起迁移。'))
      .toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: '开始迁移' }))
      .toBeDisabled()

    await userEvent.click(screen.getByRole('button', { name: 'Syncing Ent' }))
    await expect
      .element(
        screen.getByText(
          '组织停用状态尚在同步到网关，请等待同步完成后再发起迁移。'
        )
      )
      .toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: '开始迁移' }))
      .toBeDisabled()

    await userEvent.click(screen.getByRole('button', { name: 'Managed Ent' }))
    await expect
      .element(
        screen.getByText(
          '该企业已是企业托管模式或旧版计费账户数不为 1，无法发起迁移。'
        )
      )
      .toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: '开始迁移' }))
      .toBeDisabled()

    await userEvent.click(screen.getByRole('button', { name: 'Suspended Ent' }))
    await expect
      .element(screen.getByRole('button', { name: '停用组织' }))
      .toBeDisabled()
    await expect
      .element(screen.getByRole('button', { name: '恢复组织' }))
      .toBeEnabled()
    await expect
      .element(screen.getByRole('button', { name: '开始迁移' }))
      .toBeEnabled()
  })

  it('runs a non-streaming completion on /playground', async () => {
    adminServer.on('GET /models', () => ({
      body: { items: [{ name: 'gpt-4o', displayName: 'GPT-4o' }] },
    }))
    const calls: { body: unknown; authorization: string | null }[] = []
    const invokePath = '/admin/v1/playground/completions'
    const nativeFetch = globalThis.fetch
    const stub = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input, init) => {
        if (input !== invokePath) return nativeFetch(input, init)
        const request = new Request(new URL(invokePath, location.origin), init)
        calls.push({
          body: await request.json(),
          authorization: request.headers.get('authorization'),
        })
        return Response.json(
          {
            id: 'chatcmpl_1',
            choices: [
              {
                message: { role: 'assistant', content: 'Hello from gateway!' },
              },
            ],
          },
          { headers: { 'x-request-id': 'fixture-request' } }
        )
      })
    try {
      const { screen } = await renderApp('/playground')
      await userEvent.fill(
        screen.getByLabelText('模型名称（支持 :floor / :nitro / :thinking）'),
        'gpt-4o'
      )
      await userEvent.fill(screen.getByLabelText('推理 API Key'), 'sk_test_123')
      await userEvent.click(screen.getByLabelText('启用流式输出（SSE）'))
      await userEvent.click(screen.getByRole('button', { name: '发送请求' }))
      await expect
        .element(screen.getByText('Hello from gateway!', { exact: true }))
        .toBeVisible()
      expect(calls).toEqual([
        {
          authorization: `Bearer ${testSession.accessToken}`,
          body: expect.objectContaining({
            protocol: 'chat',
            model: 'gpt-4o',
            api_key: 'sk_test_123',
            stream: false,
          }),
        },
      ])
    } finally {
      stub.mockRestore()
    }
  })

  it.each([
    ['2026-12-01T00:00:00.000Z', '2026-12-31T23:59:00.000Z'],
    ['2026-12-01T00:00:00.123Z', '2026-12-31T23:59:00.987Z'],
    ['2026-11-01T06:30:45.123Z', '2026-11-01T07:30:45.987Z'],
    [null, null],
  ])(
    'symptom: editing modifier priority changes its existing %s to %s window',
    async (from, to) => {
      const modId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
      const timeWindows = [
        {
          timezone: 'Asia/Shanghai',
          days_of_week: [1, 2, 3, 4, 5],
          start_minute: 540,
          end_minute: 720,
        },
      ]
      adminServer.on('GET /pricing-modifiers', () => ({
        body: {
          items: [
            {
              id: modId,
              layer: 'PRODUCT',
              kind: 'MULTIPLIER',
              stacking: 'MULTIPLY',
              priority: 10,
              enabled: true,
              effective_from: from,
              effective_to: to,
              time_windows: timeWindows,
              match: { side: 'SUPPLIER', model: 'deepseek-flash' },
              multiplier_numerator: '2',
              multiplier_denominator: '6',
              rate_card_price_version_id: null,
            },
          ],
        },
      }))
      adminServer.on('GET /pricing-templates', () => ({
        body: { items: [], limit: 200, offset: 0 },
      }))
      adminServer.on('PUT /pricing-modifiers', () => ({ body: { id: modId } }))

      const { screen } = await renderApp('/pricing-modifiers')
      await expect
        .element(screen.getByText('≈33.333333%', { exact: true }))
        .toBeVisible()
      await userEvent.click(screen.getByRole('button', { name: '更多操作' }))
      await userEvent.click(screen.getByRole('menuitem', { name: '编辑' }))
      await expect
        .element(screen.getByLabelText('价格倍率'))
        .toHaveValue('33.333333')
      await userEvent.fill(screen.getByLabelText('优先级'), '13')
      await userEvent.click(screen.getByRole('button', { name: '保存规则' }))
      await vi.waitFor(() =>
        expect(adminServer.requestsTo('PUT /pricing-modifiers')).toHaveLength(1)
      )
      const sent = adminServer.requestsTo('PUT /pricing-modifiers')[0]
        ?.body as Record<string, unknown>
      expect(sent.id).toBe(modId)
      expect(sent.priority).toBe(13)
      expect(sent.effective_from).toBe(from)
      expect(sent.effective_to).toBe(to)
      expect(sent.time_windows).toEqual(timeWindows)
      expect(sent.multiplier_numerator).toBe('2')
      expect(sent.multiplier_denominator).toBe('6')
    }
  )

  it('triggers live channel probe and manual circuit reset on /channels', async () => {
    const channelId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    const accountId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    adminServer.on('GET /channels', () => ({
      body: {
        items: [
          {
            id: channelId,
            accountId,
            name: 'DeepSeek Direct',
            kind: 'deepseek',
            providerPluginId: null,
            providerBindingRevision: 1,
            baseUrl: 'https://api.deepseek.com',
            keyHint: 'sk-***df',
            secretSyncPending: false,
            rpm: 1000,
            concurrency: 100,
            enabled: true,
            routingPolicy: {},
            adapterConfig: {},
            syncStatus: 'SYNCED',
            syncedRevision: 1,
            desiredRevision: 1,
            lastSyncError: null,
            createdAt: '2026-12-01T00:00:00.000Z',
            updatedAt: '2026-12-01T00:00:00.000Z',
          },
        ],
        limit: 20,
        offset: 0,
      },
    }))
    adminServer.on('GET /upstream-accounts', () => ({
      body: {
        items: [{ id: accountId, name: 'DeepSeek Corp' }],
        limit: 200,
        offset: 0,
      },
    }))
    adminServer.on('GET /channels/health', () => ({
      body: {
        channels: [
          { channel_id: channelId, state: 'OPEN', consecutive_failures: 3 },
        ],
      },
    }))
    adminServer.on(`POST /channels/${channelId}/test`, () => ({
      body: {
        channel_id: channelId,
        channel_name: 'DeepSeek Direct',
        enabled: true,
        sync_status: 'SYNCED',
        mode: 'live',
        ok: true,
        health: { channel_id: channelId, state: 'CLOSED' },
        probe: { ok: true, reachable: true, http_status: 200, latency_ms: 88 },
        preview: { url: 'https://api.deepseek.com/v1/chat/completions' },
      },
    }))
    adminServer.on(`POST /channels/${channelId}/circuit/reset`, () => ({
      body: { ok: true, channel: { channel_id: channelId, state: 'CLOSED' } },
    }))

    const { screen } = await renderApp('/channels')
    await expect.element(screen.getByText('DeepSeek Direct')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '更多操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '重置熔断器' }))
    await vi.waitFor(() =>
      expect(
        adminServer.requestsTo(`POST /channels/${channelId}/circuit/reset`)
      ).toHaveLength(1)
    )
    await userEvent.click(screen.getByRole('button', { name: '更多操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '测试连接' }))
    await expect.element(screen.getByText('渠道检查通过')).toBeVisible()
    expect(
      adminServer.requestsTo(`POST /channels/${channelId}/test`)[0]?.body
    ).toMatchObject({ mode: 'live' })
  })
})
