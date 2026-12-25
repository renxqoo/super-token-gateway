import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { type AdminUsageMonitorFinding } from '@/api/observability'
import { useAuthStore } from '@/stores/auth-store'
import { UsageMonitorReplayBanner } from '../usage-monitor-replay-banner'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

const orgId = '94000000-0000-4000-8000-000000000001'
const findingId = '94000000-0000-4000-8000-000000000011'

const sampleFinding: AdminUsageMonitorFinding = {
  id: findingId,
  organization_id: orgId,
  organization_name: 'Burst Corp',
  organization_slug: 'burst-corp',
  api_key_id: null,
  rule_code: 'SPEND_SPIKE',
  severity: 'CRITICAL',
  status: 'OPEN',
  window_start: '2026-12-22T07:00:00.000Z',
  window_end: '2026-12-22T08:00:00.000Z',
  metrics: { multiplier: 9.4 },
  resolved_by_user_id: null,
  resolved_at: null,
  created_at: '2026-12-22T08:01:00.000Z',
}

describe('UsageMonitor regressions (P2 #23 localized enums, P2 #24 paginated summary scope)', () => {
  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
  })

  it('symptom: P2 #23 UsageMonitor filters and resolve confirmation render localized Chinese labels instead of raw enum codes', async () => {
    adminServer.on('GET /usage-monitor/findings', () => ({
      body: {
        items: [sampleFinding],
        next_cursor: null,
        total: 1,
      },
    }))

    const { screen } = await renderApp('/usage-monitor')
    await expect.element(screen.getByText('Burst Corp')).toBeVisible()

    await userEvent.click(
      screen.getByRole('combobox', { name: '按处理状态筛选' })
    )
    await expect
      .element(screen.getByRole('option', { name: '待处理' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('option', { name: '已确认' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('option', { name: '已解决' }))
      .toBeVisible()
    expect(screen.getByRole('option', { name: 'OPEN' }).query()).toBeNull()
    await userEvent.keyboard('{Escape}')

    await userEvent.click(
      screen.getByRole('combobox', { name: '按严重等级筛选' })
    )
    await expect
      .element(screen.getByRole('option', { name: '提示' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('option', { name: '警告' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('option', { name: '严重' }))
      .toBeVisible()
    expect(screen.getByRole('option', { name: 'CRITICAL' }).query()).toBeNull()
    await userEvent.keyboard('{Escape}')

    await userEvent.click(
      screen.getByRole('combobox', { name: '按触发规则筛选' })
    )
    await expect
      .element(screen.getByRole('option', { name: '费用突增' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('option', { name: '高频报错' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('option', { name: '高拒绝率' }))
      .toBeVisible()
    expect(
      screen.getByRole('option', { name: 'SPEND_SPIKE' }).query()
    ).toBeNull()
    await userEvent.keyboard('{Escape}')

    await userEvent.click(screen.getByRole('button', { name: '标为已解决' }))
    await expect.element(screen.getByText(/「费用突增」异常告警/)).toBeVisible()
    expect(screen.getByText(/SPEND_SPIKE/).query()).toBeNull()
  })

  it('symptom: P2 #24 UsageMonitorReplayBanner clearly scopes partial counts to current page when total exceeds items.length', async () => {
    const screen = await render(
      <UsageMonitorReplayBanner
        lastReplay={null}
        total={150}
        items={[
          sampleFinding,
          {
            ...sampleFinding,
            id: '94000000-0000-4000-8000-000000000012',
            rule_code: 'ERROR_BURST',
            status: 'RESOLVED',
          },
        ]}
      />
    )

    await expect
      .element(screen.getByText(/共 150 条异常发现 · 本页 2 条中待处理 1 条/))
      .toBeVisible()
    await expect
      .element(screen.getByText(/本页分布：费用突增 1 · 高频报错 1/))
      .toBeVisible()
  })
})
