import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { type Channel, type ChannelKey } from '@/api/channels'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

describe('Channels & Multi-Key Pool management', () => {
  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
  })

  it('creates a channel, adds an encrypted key, displays cooldown status, and resets cooldown', async () => {
    const channelId = '11111111-1111-4111-8111-111111111111'
    const cooledKeyId = '22222222-2222-4222-8222-222222222222'
    const newKeyId = '33333333-3333-4333-8333-333333333333'

    const channels: Channel[] = []
    const keys: ChannelKey[] = [
      {
        id: cooledKeyId,
        channel_id: channelId,
        label: 'primary-key',
        secret_hint: 'sk-a...1111',
        weight: 100,
        enabled: true,
        cooldown_until: '2099-01-01T00:00:00.000Z',
        consecutive_failures: 3,
        last_error_code: 'rate_limited_429',
        created_at: '2026-12-20T00:00:00.000Z',
      },
    ]

    adminServer.on('GET /providers/presets', () => ({
      body: {
        items: [
          {
            key: 'openai',
            display_name: 'OpenAI',
            category: 'global_frontier',
            default_base_url: 'https://api.openai.com',
            description: 'OpenAI API',
          },
          {
            key: 'anthropic',
            display_name: 'Anthropic',
            category: 'global_frontier',
            default_base_url: 'https://api.anthropic.com',
            description: 'Anthropic API',
          },
        ],
        total: 2,
      },
    }))
    adminServer.on('GET /channels', () => ({ body: { items: [...channels] } }))
    adminServer.on('POST /channels', ({ body }) => {
      const input = body as {
        name: string
        provider_preset: string
        base_url: string
        routing_policy: { zdr?: boolean; region?: string }
        cost_multiplier_bps: number
        priority: number
        weight: number
        enabled: boolean
      }
      const created: Channel = {
        id: channelId,
        name: input.name,
        provider_preset: input.provider_preset,
        base_url: input.base_url,
        routing_policy: input.routing_policy ?? {},
        cost_multiplier_bps: input.cost_multiplier_bps,
        soft_budget_usd_atoms: null,
        soft_budget_window: null,
        priority: input.priority,
        weight: input.weight,
        enabled: input.enabled,
        auto_disabled_reason: null,
        created_at: '2026-12-21T00:00:00.000Z',
      }
      channels.push(created)
      return { status: 201, body: { channel: created } }
    })
    adminServer.on(`GET /channels/${channelId}/keys`, () => ({
      body: { items: [...keys] },
    }))
    adminServer.on(`POST /channels/${channelId}/keys`, ({ body }) => {
      const input = body as { label: string; secret: string; weight: number }
      const created: ChannelKey = {
        id: newKeyId,
        channel_id: channelId,
        label: input.label,
        secret_hint: 'sk-b...2222',
        weight: input.weight,
        enabled: true,
        cooldown_until: null,
        consecutive_failures: 0,
        last_error_code: null,
        created_at: '2026-12-21T01:00:00.000Z',
      }
      keys.push(created)
      return { status: 201, body: { channel_key: created } }
    })
    adminServer.on(`PATCH /channels/${channelId}/keys/${cooledKeyId}`, () => {
      const target = keys.find((k) => k.id === cooledKeyId)!
      target.cooldown_until = null
      target.consecutive_failures = 0
      target.last_error_code = null
      return { body: { channel_key: { ...target } } }
    })

    const { screen } = await renderApp('/channels')

    await userEvent.click(screen.getByRole('button', { name: '新建渠道' }))
    await userEvent.fill(screen.getByLabelText('渠道名称'), 'Anthropic EU')
    await userEvent.click(screen.getByRole('combobox', { name: '供应商预设' }))
    await userEvent.click(screen.getByRole('option', { name: /Anthropic/ }))
    await userEvent.fill(
      screen.getByLabelText('路由区域（routing_policy.region）'),
      'eu'
    )
    await userEvent.click(screen.getByRole('button', { name: '创建渠道' }))

    await expect.element(screen.getByText('Anthropic EU')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '密钥池' }))

    await expect.element(screen.getByText('sk-a...1111')).toBeVisible()
    await expect.element(screen.getByText('冷却中')).toBeVisible()
    await expect.element(screen.getByText('rate_limited_429')).toBeVisible()

    await userEvent.fill(screen.getByLabelText('标签'), 'backup-key')
    await userEvent.fill(
      screen.getByLabelText('上游密钥（Secret）'),
      'sk-ant-backup-2222'
    )
    await userEvent.click(screen.getByRole('button', { name: '添加密钥' }))
    await expect.element(screen.getByText('sk-b...2222')).toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '重置冷却' }))
    await expect.element(screen.getByText('冷却中')).not.toBeInTheDocument()

    const patchReqs = adminServer.requestsTo(
      `PATCH /channels/${channelId}/keys/${cooledKeyId}`
    )
    expect(patchReqs).toHaveLength(1)
    expect(patchReqs[0]?.body).toEqual({ clear_cooldown: true })
  })

  it('symptom: switching ChannelKeysSheet clears unsaved secret/label, rotates keys via PATCH, and confirms before DELETE', async () => {
    const channelAId = '11111111-1111-4111-8111-1111111111aa'
    const channelBId = '11111111-1111-4111-8111-1111111111bb'
    const keyBId = '22222222-2222-4222-8222-2222222222bb'

    let keysB: ChannelKey[] = [
      {
        id: keyBId,
        channel_id: channelBId,
        label: 'prod-b-1',
        secret_hint: 'sk-b...old1',
        weight: 100,
        enabled: true,
        cooldown_until: null,
        consecutive_failures: 0,
        last_error_code: null,
        created_at: '2026-12-20T00:00:00.000Z',
      },
    ]

    adminServer.on('GET /providers/presets', () => ({
      body: {
        items: [
          {
            key: 'openai',
            display_name: 'OpenAI',
            category: 'global_frontier',
            default_base_url: 'https://api.openai.com',
            description: 'OpenAI API',
          },
        ],
        total: 1,
      },
    }))
    adminServer.on('GET /channels', () => ({
      body: {
        items: [
          {
            id: channelAId,
            name: 'Channel Alpha',
            provider_preset: 'openai',
            base_url: 'https://alpha.example.com',
            routing_policy: {},
            cost_multiplier_bps: 10000,
            soft_budget_usd_atoms: null,
            soft_budget_window: null,
            priority: 100,
            weight: 100,
            enabled: true,
            auto_disabled_reason: null,
            created_at: '2026-12-20T00:00:00.000Z',
          },
          {
            id: channelBId,
            name: 'Channel Beta',
            provider_preset: 'openai',
            base_url: 'https://beta.example.com',
            routing_policy: {},
            cost_multiplier_bps: 10000,
            soft_budget_usd_atoms: null,
            soft_budget_window: null,
            priority: 100,
            weight: 100,
            enabled: true,
            auto_disabled_reason: null,
            created_at: '2026-12-20T00:00:00.000Z',
          },
        ],
      },
    }))
    adminServer.on(`GET /channels/${channelAId}/keys`, () => ({
      body: { items: [] },
    }))
    adminServer.on(`GET /channels/${channelBId}/keys`, () => ({
      body: { items: [...keysB] },
    }))
    adminServer.on(
      `PATCH /channels/${channelBId}/keys/${keyBId}`,
      ({ body }) => {
        const patch = body as {
          label?: string
          weight?: number
          secret?: string
        }
        keysB = keysB.map((k) =>
          k.id === keyBId
            ? {
                ...k,
                label: patch.label ?? k.label,
                weight: patch.weight ?? k.weight,
                secret_hint: patch.secret ? 'sk-b...new9' : k.secret_hint,
              }
            : k
        )
        return { body: { channel_key: keysB[0] } }
      }
    )
    adminServer.on(`DELETE /channels/${channelBId}/keys/${keyBId}`, () => {
      keysB = []
      return { body: { deleted: true } }
    })

    const { screen } = await renderApp('/channels')
    await expect.element(screen.getByText('Channel Alpha')).toBeVisible()

    const poolButtons = screen.getByRole('button', { name: '密钥池' })
    await userEvent.click(poolButtons.nth(0))
    await expect
      .element(screen.getByText('密钥池：Channel Alpha'))
      .toBeVisible()

    await userEvent.fill(screen.getByLabelText('标签'), 'alpha-secret-label')
    await userEvent.fill(
      screen.getByLabelText('上游密钥（Secret）'),
      'sk-alpha-sensitive-secret'
    )
    await userEvent.keyboard('{Escape}')

    await userEvent.click(poolButtons.nth(1))
    await expect.element(screen.getByText('密钥池：Channel Beta')).toBeVisible()
    await expect.element(screen.getByLabelText('标签')).toHaveValue('')
    await expect
      .element(screen.getByLabelText('上游密钥（Secret）'))
      .toHaveValue('')

    await userEvent.click(screen.getByRole('button', { name: '轮换' }))
    await userEvent.clear(screen.getByLabelText('密钥标签'))
    await userEvent.fill(screen.getByLabelText('密钥标签'), 'prod-b-rotated')
    await userEvent.clear(screen.getByLabelText('密钥权重'))
    await userEvent.fill(screen.getByLabelText('密钥权重'), '250')
    await userEvent.fill(
      screen.getByLabelText('新上游密钥（留空表示不轮换密钥）'),
      'sk-beta-rotated-9999'
    )
    await userEvent.click(screen.getByRole('button', { name: '保存变更' }))

    const rotateReqs = adminServer.requestsTo(
      `PATCH /channels/${channelBId}/keys/${keyBId}`
    )
    expect(rotateReqs).toHaveLength(1)
    expect(rotateReqs[0]?.body).toEqual({
      label: 'prod-b-rotated',
      weight: 250,
      secret: 'sk-beta-rotated-9999',
    })
    await expect.element(screen.getByText('sk-b...new9')).toBeVisible()

    await userEvent.click(
      screen.getByRole('button', { name: '删除密钥 prod-b-rotated' })
    )
    expect(
      adminServer.requestsTo(`DELETE /channels/${channelBId}/keys/${keyBId}`)
    ).toHaveLength(0)
    await expect.element(screen.getByText('删除渠道密钥')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '确认删除' }))
    expect(
      adminServer.requestsTo(`DELETE /channels/${channelBId}/keys/${keyBId}`)
    ).toHaveLength(1)
  })

  it('symptom: P3-11 channel keys sheet footer states 首尾脱敏掩码 instead of 仅展示末 4 位掩码', async () => {
    const channelId = '11111111-1111-4111-8111-1111111111cc'
    adminServer.on('GET /providers/presets', () => ({
      body: { items: [], total: 0 },
    }))
    adminServer.on('GET /channels', () => ({
      body: {
        items: [
          {
            id: channelId,
            name: 'Mask Check Channel',
            provider_preset: 'openai',
            base_url: 'https://api.openai.com',
            routing_policy: {},
            cost_multiplier_bps: 10000,
            soft_budget_usd_atoms: null,
            soft_budget_window: null,
            priority: 100,
            weight: 100,
            enabled: true,
            auto_disabled_reason: null,
            created_at: '2026-12-20T00:00:00.000Z',
          },
        ],
      },
    }))
    adminServer.on(`GET /channels/${channelId}/keys`, () => ({
      body: { items: [] },
    }))

    const { screen } = await renderApp('/channels')
    await userEvent.click(screen.getByRole('button', { name: '密钥池' }))
    await expect.element(screen.getByText(/首尾脱敏掩码/)).toBeVisible()
    expect(screen.getByText(/仅展示末 4 位掩码/).query()).toBeNull()
  })

  it('symptom: concurrent channel probes clobber single testingChannelId instead of tracking in-flight IDs independently', async () => {
    const channelAId = '11111111-1111-4111-8111-1111111111d1'
    const channelBId = '11111111-1111-4111-8111-1111111111d2'
    let resolveProbeA!: () => void
    const probeAPromise = new Promise<void>((resolve) => {
      resolveProbeA = resolve
    })

    adminServer.on('GET /providers/presets', () => ({
      body: { items: [], total: 0 },
    }))
    adminServer.on('GET /channels', () => ({
      body: {
        items: [
          {
            id: channelAId,
            name: 'Slow Probe Channel',
            provider_preset: 'openai',
            base_url: 'https://slow.example.com',
            routing_policy: {},
            cost_multiplier_bps: 10000,
            soft_budget_usd_atoms: null,
            soft_budget_window: null,
            priority: 100,
            weight: 100,
            enabled: true,
            auto_disabled_reason: null,
            created_at: '2026-12-20T00:00:00.000Z',
          },
          {
            id: channelBId,
            name: 'Fast Probe Channel',
            provider_preset: 'openai',
            base_url: 'https://fast.example.com',
            routing_policy: {},
            cost_multiplier_bps: 10000,
            soft_budget_usd_atoms: null,
            soft_budget_window: null,
            priority: 100,
            weight: 100,
            enabled: true,
            auto_disabled_reason: null,
            created_at: '2026-12-20T00:00:00.000Z',
          },
        ],
      },
    }))
    adminServer.on(`POST /channels/${channelAId}/test`, async () => {
      await probeAPromise
      return {
        body: {
          ok: true,
          http_status: 200,
          latency_ms: 420,
          error_code: null,
          error_message: null,
          models_count: 3,
          tested_at: '2026-12-22T09:00:00.000Z',
        },
      }
    })
    adminServer.on(`POST /channels/${channelBId}/test`, () => ({
      body: {
        ok: true,
        http_status: 200,
        latency_ms: 55,
        error_code: null,
        error_message: null,
        models_count: 2,
        tested_at: '2026-12-22T09:00:00.000Z',
      },
    }))

    const { screen } = await renderApp('/channels')
    const rowA = screen.getByRole('row', { name: /Slow Probe Channel/ })
    const rowB = screen.getByRole('row', { name: /Fast Probe Channel/ })

    await userEvent.click(rowA.getByRole('button', { name: '测活' }))
    await expect
      .element(rowA.getByRole('button', { name: '测试中…' }))
      .toBeDisabled()

    await userEvent.click(rowB.getByRole('button', { name: '测活' }))
    await expect.element(rowB.getByText(/55ms/)).toBeVisible()
    await expect
      .element(rowB.getByRole('button', { name: '测活' }))
      .toBeEnabled()
    await expect
      .element(rowA.getByRole('button', { name: '测试中…' }))
      .toBeDisabled()

    resolveProbeA()
    await expect.element(rowA.getByText(/420ms/)).toBeVisible()
    await expect
      .element(rowA.getByRole('button', { name: '测活' }))
      .toBeEnabled()
  })
})
