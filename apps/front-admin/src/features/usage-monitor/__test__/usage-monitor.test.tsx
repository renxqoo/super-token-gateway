import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

describe('Usage Monitor & Global API Keys management', () => {
  const findingId = '12121212-1212-4121-8121-121212121201'
  const keyId = '34343434-3434-4343-8343-343434343401'
  const orgId = '56565656-5656-4565-8565-565656565601'

  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
  })

  it('acknowledges, resolves findings and replays detection on /usage-monitor', async () => {
    let status: 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED' = 'OPEN'

    adminServer.on('GET /usage-monitor/findings', () => ({
      body: {
        items: [
          {
            id: findingId,
            organization_id: orgId,
            organization_name: 'Burst Corp',
            organization_slug: 'burst-corp',
            api_key_id: keyId,
            api_key_name: 'leaked-key',
            api_key_prefix: 'sk_live_leak',
            rule_code: 'SPEND_SPIKE',
            severity: 'CRITICAL',
            status,
            window_start: '2026-12-22T07:00:00.000Z',
            window_end: '2026-12-22T08:00:00.000Z',
            metrics: { multiplier: 9.4, current_atoms: '90000000000' },
            resolved_by_user_id: null,
            resolved_at: null,
            created_at: '2026-12-22T08:01:00.000Z',
          },
        ],
      },
    }))
    adminServer.on(
      `PATCH /usage-monitor/findings/${findingId}`,
      ({ body }) => {
        status = (body as { status: 'ACKNOWLEDGED' | 'RESOLVED' }).status
        return { body: { finding: { id: findingId, status } } }
      }
    )
    adminServer.on('POST /usage-monitor/replay', () => ({
      body: {
        summary: {
          window_start: '2026-12-22T07:00:00.000Z',
          window_end: '2026-12-22T08:00:00.000Z',
          findings_created: 2,
          error_burst_findings: 1,
          spend_spike_findings: 1,
          high_reject_rate_findings: 0,
        },
      },
    }))

    const { screen } = await renderApp('/usage-monitor')

    await expect.element(screen.getByText('Burst Corp')).toBeVisible()
    await expect
      .element(screen.getByText('费用突增', { exact: true }))
      .toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '确认' }))
    await expect.element(screen.getByText('已确认')).toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '标为已解决' }))
    await expect.element(screen.getByText('已解决')).toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '立即执行检测' }))
    await expect.element(screen.getByText(/新增发现 2 条/)).toBeVisible()

    expect(
      adminServer.requestsTo(`PATCH /usage-monitor/findings/${findingId}`)
    ).toHaveLength(2)
    expect(adminServer.requestsTo('POST /usage-monitor/replay')).toHaveLength(1)
  })

  it('edits and urgently revokes a global API key on /api-keys', async () => {
    let keyEnabled = true
    let keyTags = ['prod']

    adminServer.on('GET /orgs', () => ({
      body: {
        items: [
          {
            id: orgId,
            name: 'Burst Corp',
            slug: 'burst-corp',
            kind: 'TEAM',
            settlement_currency: 'USD',
            referral_code: 'BURST',
            referred_by_org_id: null,
            min_balance_atoms: '0',
            max_concurrency: 50,
            disabled: false,
            created_at: '2026-12-01T00:00:00.000Z',
            cash_atoms: '10000000000',
            balance_version: '1',
            frozen_debt: false,
          },
        ],
      },
    }))
    adminServer.on('GET /api-keys', () => ({
      body: {
        items: [
          {
            id: keyId,
            organization_id: orgId,
            organization_name: 'Burst Corp',
            organization_slug: 'burst-corp',
            created_by_user_id: testSession.user.id,
            member_user_id: null,
            name: 'leaked-key',
            key_prefix: 'sk_live_leak',
            allowed_models: null,
            tags: keyTags,
            rpm_limit: 60,
            tpm_limit: null,
            max_concurrency: 10,
            spend_limit_atoms: null,
            spend_limit_window: null,
            enabled: keyEnabled,
            expires_at: null,
            last_used_at: '2026-12-22T08:00:00.000Z',
            created_at: '2026-12-20T00:00:00.000Z',
          },
        ],
      },
    }))
    adminServer.on(`PATCH /api-keys/${keyId}`, ({ body }) => {
      const patch = body as { tags?: string[] }
      if (patch.tags) keyTags = patch.tags
      return { body: { api_key: { id: keyId, tags: keyTags } } }
    })
    adminServer.on(`DELETE /api-keys/${keyId}`, () => {
      keyEnabled = false
      return { body: { revoked: true, api_key: { id: keyId, enabled: false } } }
    })

    const { screen } = await renderApp('/api-keys')

    await expect.element(screen.getByText('leaked-key')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '编辑' }))
    await userEvent.fill(
      screen.getByLabelText('标签（逗号分隔）'),
      'prod, throttled'
    )
    await userEvent.click(screen.getByRole('button', { name: '保存变更' }))

    const patchReqs = adminServer.requestsTo(`PATCH /api-keys/${keyId}`)
    expect(patchReqs).toHaveLength(1)
    expect(patchReqs[0]?.body).toMatchObject({ tags: ['prod', 'throttled'] })

    await userEvent.click(screen.getByRole('button', { name: '紧急吊销' }))
    await userEvent.click(screen.getByRole('button', { name: '确认吊销' }))
    expect(adminServer.requestsTo(`DELETE /api-keys/${keyId}`)).toHaveLength(1)
  })
})
