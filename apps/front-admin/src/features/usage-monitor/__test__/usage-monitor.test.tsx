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
  const revokedKeyId = '34343434-3434-4343-8343-343434343402'
  const orgId = '56565656-5656-4565-8565-565656565601'

  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
  })

  it('acknowledges, confirms before resolving findings, pauses invalid UUID filters, and replays detection on /usage-monitor', async () => {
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
        next_cursor: null,
        total: 1,
      },
    }))
    adminServer.on(`PATCH /usage-monitor/findings/${findingId}`, ({ body }) => {
      status = (body as { status: 'ACKNOWLEDGED' | 'RESOLVED' }).status
      return { body: { finding: { id: findingId, status } } }
    })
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
    await expect.element(screen.getByText('共 1 条')).toBeVisible()
    await expect
      .element(screen.getByText('费用突增', { exact: true }))
      .toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '确认' }))
    await expect.element(screen.getByText('已确认')).toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '标为已解决' }))
    expect(
      adminServer.requestsTo(`PATCH /usage-monitor/findings/${findingId}`)
    ).toHaveLength(1)
    await expect.element(screen.getByText('确认标记异常已解决')).toBeVisible()
    await userEvent.click(
      screen.getByRole('button', { name: '确认标为已解决' })
    )
    await expect.element(screen.getByText('已解决')).toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '立即执行检测' }))
    await expect.element(screen.getByText(/新增发现 2 条/)).toBeVisible()

    const beforeInvalidCount = adminServer.requestsTo(
      'GET /usage-monitor/findings'
    ).length
    await userEvent.fill(
      screen.getByPlaceholder('按组织 UUID 筛选…'),
      'not-a-valid-uuid'
    )
    await expect
      .element(screen.getByText('请输入完整有效的组织 UUID'))
      .toBeVisible()
    expect(adminServer.requestsTo('GET /usage-monitor/findings')).toHaveLength(
      beforeInvalidCount
    )

    expect(
      adminServer.requestsTo(`PATCH /usage-monitor/findings/${findingId}`)
    ).toHaveLength(2)
    expect(adminServer.requestsTo('POST /usage-monitor/replay')).toHaveLength(1)
  })

  it('edits with LIFETIME spend window, uses organization_currency directly, enforces revoked key lock, and supports cursor pagination on /api-keys', async () => {
    let keyTags = ['prod']
    const nextCursor = {
      before_created_at: '2026-12-19T00:00:00.000000Z',
      before_id: revokedKeyId,
    }

    adminServer.on('GET /orgs', () => ({
      body: { items: [], next_cursor: null, total: 0 },
    }))
    adminServer.on('GET /api-keys', ({ params }) => {
      if (params.before_id === revokedKeyId) {
        return {
          body: {
            items: [
              {
                id: '34343434-3434-4343-8343-343434343403',
                organization_id: orgId,
                organization_name: 'Page Two Org',
                organization_slug: 'page-two',
                organization_currency: 'USD',
                created_by_user_id: testSession.user.id,
                member_user_id: null,
                name: 'second-page-key',
                key_prefix: 'sk_live_p2',
                allowed_models: null,
                tags: [],
                rpm_limit: null,
                tpm_limit: null,
                max_concurrency: null,
                spend_limit_atoms: null,
                spend_limit_window: null,
                enabled: true,
                revoked_at: null,
                expires_at: null,
                last_used_at: null,
                created_at: '2026-12-18T00:00:00.000Z',
              },
            ],
            next_cursor: null,
            total: 3,
          },
        }
      }
      return {
        body: {
          items: [
            {
              id: keyId,
              organization_id: orgId,
              organization_name: 'Burst Corp CN',
              organization_slug: 'burst-cn',
              organization_currency: 'CNY',
              created_by_user_id: testSession.user.id,
              member_user_id: null,
              name: 'leaked-key',
              key_prefix: 'sk_live_leak',
              allowed_models: null,
              tags: keyTags,
              rpm_limit: 60,
              tpm_limit: null,
              max_concurrency: 10,
              spend_limit_atoms: '50000000000',
              spend_limit_window: 'DAILY',
              current_spend_atoms: '10000000000',
              current_spend_window_key: '2026-12-22',
              enabled: true,
              revoked_at: null,
              expires_at: null,
              last_used_at: '2026-12-22T08:00:00.000Z',
              created_at: '2026-12-20T00:00:00.000Z',
            },
            {
              id: revokedKeyId,
              organization_id: orgId,
              organization_name: 'Burst Corp CN',
              organization_slug: 'burst-cn',
              organization_currency: 'CNY',
              created_by_user_id: testSession.user.id,
              member_user_id: null,
              name: 'dead-key',
              key_prefix: 'sk_live_dead',
              allowed_models: null,
              tags: [],
              rpm_limit: null,
              tpm_limit: null,
              max_concurrency: null,
              spend_limit_atoms: null,
              spend_limit_window: null,
              enabled: false,
              revoked_at: '2026-12-21T00:00:00.000Z',
              expires_at: null,
              last_used_at: null,
              created_at: '2026-12-19T00:00:00.000Z',
            },
          ],
          next_cursor: nextCursor,
          total: 3,
        },
      }
    })
    adminServer.on(`PATCH /api-keys/${keyId}`, ({ body }) => {
      const patch = body as { tags?: string[] }
      if (patch.tags) keyTags = patch.tags
      return { body: { api_key: { id: keyId, tags: keyTags } } }
    })
    adminServer.on(`PATCH /api-keys/${revokedKeyId}`, () => ({
      body: { api_key: { id: revokedKeyId, enabled: false } },
    }))
    adminServer.on(`DELETE /api-keys/${keyId}`, () => ({
      body: {
        revoked: true,
        api_key: {
          id: keyId,
          enabled: false,
          revoked_at: '2026-12-22T09:00:00.000Z',
        },
      },
    }))

    const { screen } = await renderApp('/api-keys')

    await expect.element(screen.getByText('leaked-key')).toBeVisible()
    await expect.element(screen.getByText(/¥10\.00 \/ ¥50\.00/)).toBeVisible()
    await expect.element(screen.getByText('已吊销')).toBeVisible()
    await expect.element(screen.getByText('共 3 条')).toBeVisible()
    expect(
      screen.getByRole('button', { name: '紧急吊销' }).elements()
    ).toHaveLength(1)

    const editButtons = screen.getByRole('button', { name: '编辑' })
    await userEvent.click(editButtons.nth(0))
    await expect
      .element(screen.getByLabelText('消费上限（CNY，可选）'))
      .toHaveValue('50')
    await userEvent.fill(
      screen.getByLabelText('标签（逗号分隔）'),
      'prod, throttled'
    )
    await userEvent.click(
      screen.getByRole('combobox', { name: '消费限额周期' })
    )
    await userEvent.click(screen.getByRole('option', { name: /LIFETIME/ }))
    await userEvent.click(screen.getByRole('button', { name: '保存变更' }))

    const patchReqs = adminServer.requestsTo(`PATCH /api-keys/${keyId}`)
    expect(patchReqs).toHaveLength(1)
    expect(patchReqs[0]?.body).toMatchObject({
      tags: ['prod', 'throttled'],
      spend_limit_window: 'LIFETIME',
    })

    await userEvent.click(editButtons.nth(1))
    await expect
      .element(screen.getByText('该密钥已被永久吊销，不可重新启用'))
      .toBeVisible()
    await expect
      .element(screen.getByRole('switch', { name: '启用状态' }))
      .toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: '保存变更' }))
    const revokedPatchReqs = adminServer.requestsTo(
      `PATCH /api-keys/${revokedKeyId}`
    )
    expect(revokedPatchReqs).toHaveLength(1)
    expect(
      Object.hasOwn(
        revokedPatchReqs[0]?.body as Record<string, unknown>,
        'enabled'
      )
    ).toBe(false)

    await userEvent.click(screen.getByRole('button', { name: '紧急吊销' }))
    await userEvent.click(screen.getByRole('button', { name: '确认吊销' }))
    expect(adminServer.requestsTo(`DELETE /api-keys/${keyId}`)).toHaveLength(1)

    await userEvent.click(screen.getByRole('button', { name: '下一页' }))
    await expect.element(screen.getByText('second-page-key')).toBeVisible()
    const listReqs = adminServer.requestsTo('GET /api-keys')
    expect(listReqs.at(-1)?.params).toMatchObject({
      before_created_at: nextCursor.before_created_at,
      before_id: nextCursor.before_id,
    })
  })
})
