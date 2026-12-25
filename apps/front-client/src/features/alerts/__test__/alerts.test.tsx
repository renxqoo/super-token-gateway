import '@/styles/index.css'
import { clientServer, testSession } from '@/test-utils/client-server'
import { renderApp } from '@/test-utils/render-app'
import { resetCurrencyRegistry } from '@gateway/console-ui/lib/currency-registry'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { type AlertRule } from '@/api/alerts'
import { useAuthStore } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/client-server')
  return { clientApiOrigin: '', http }
})

const orgId = '20000000-0000-4000-8000-000000000033'
const ruleId1 = '60000000-0000-4000-8000-000000000001'
const ruleId2 = '60000000-0000-4000-8000-000000000002'

function seedWorkspace() {
  useAuthStore.getState().setSession(testSession)
  useWorkspaceStore.getState().setOrg(orgId)
  clientServer.on('GET /currencies', () => ({
    body: {
      items: [
        {
          code: 'USD',
          name: 'US Dollar',
          symbol: '$',
          decimals: 9,
          minor_digits: 2,
          kind: 'FIAT',
          settlement_enabled: true,
          fiat_payment_enabled: true,
          created_at: '2026-12-01T00:00:00.000Z',
        },
      ],
    },
  }))
  clientServer.on('GET /orgs', () => ({
    body: {
      items: [
        {
          id: orgId,
          name: 'Alerts Org',
          slug: 'alerts-org',
          kind: 'TEAM',
          settlement_currency: 'USD',
          referral_code: 'REF-ALERTS',
          referred_by_org_id: null,
          min_balance_atoms: '0',
          max_concurrency: 20,
          disabled: false,
          created_at: '2026-12-01T00:00:00.000Z',
          member_role: 'OWNER',
        },
      ],
    },
  }))
  clientServer.on(`GET /orgs/${orgId}/wallet`, () => ({
    body: {
      organization_id: orgId,
      currency: 'USD',
      cash_atoms: '50000000000',
      grant_atoms: '0',
      grant_remaining_atoms: '0',
      subscription_atoms: '0',
      subscription_remaining_atoms: '0',
      available_atoms: '50000000000',
      reserved_atoms: '0',
      frozen_debt: false,
      debt_atoms: '0',
      balance_version: '1',
      updated_at: '2026-12-01T00:00:00.000Z',
      grants: [],
    },
  }))
}

beforeEach(() => {
  clientServer.reset()
  useAuthStore.getState().clear()
  useWorkspaceStore.getState().reset()
  resetCurrencyRegistry()
})

describe('self-service alerts and deliveries', () => {
  it('creates rules, tests webhook with success and 400 ssrf_blocked feedback, and displays deliveries', async () => {
    seedWorkspace()
    const rules: AlertRule[] = [
      {
        id: ruleId1,
        organization_id: orgId,
        kind: 'ERROR_RATE',
        threshold_atoms: '500',
        webhook_url: 'https://hooks.example.test/alerts',
        notify_email: 'ops@example.test',
        cooldown_seconds: 600,
        enabled: true,
        last_triggered_at: null,
        created_at: '2026-12-20T00:00:00.000Z',
        updated_at: '2026-12-20T00:00:00.000Z',
      },
    ]
    let blockSsrf = false

    clientServer.on(`GET /orgs/${orgId}/alerts`, () => ({
      body: { items: [...rules] },
    }))
    clientServer.on(`POST /orgs/${orgId}/alerts`, ({ body }) => {
      const payload = body as {
        kind: AlertRule['kind']
        threshold_atoms: string
        webhook_url: string | null
        notify_email: string | null
        cooldown_seconds: number
        enabled: boolean
      }
      const created: AlertRule = {
        id: ruleId2,
        organization_id: orgId,
        kind: payload.kind,
        threshold_atoms: payload.threshold_atoms,
        webhook_url: payload.webhook_url,
        notify_email: payload.notify_email,
        cooldown_seconds: payload.cooldown_seconds,
        enabled: payload.enabled,
        last_triggered_at: null,
        created_at: '2026-12-21T00:00:00.000Z',
        updated_at: '2026-12-21T00:00:00.000Z',
      }
      rules.push(created)
      return { status: 201, body: { alert_rule: created } }
    })
    clientServer.on(`POST /orgs/${orgId}/alerts/${ruleId1}/test`, () => {
      if (blockSsrf) {
        return {
          status: 400,
          body: {
            error: {
              code: 'ssrf_blocked',
              message: 'Private or loopback webhook addresses are forbidden',
            },
          },
        }
      }
      return {
        body: {
          ok: true,
          http_status: 200,
          latency_ms: 42,
          error: null,
          delivery_id: '61000000-0000-4000-8000-000000000001',
        },
      }
    })
    clientServer.on(`GET /orgs/${orgId}/alerts/deliveries`, () => ({
      body: {
        items: [
          {
            id: '61000000-0000-4000-8000-000000000001',
            rule_id: ruleId1,
            organization_id: orgId,
            channel: 'WEBHOOK',
            status: 'DELIVERED',
            payload: { event: 'alert.test', rule_id: ruleId1 },
            attempts: 1,
            next_attempt_at: '2026-12-21T00:00:00.000Z',
            last_http_status: 200,
            last_error: null,
            created_at: '2026-12-21T00:00:00.000Z',
            delivered_at: '2026-12-21T00:00:01.000Z',
          },
        ],
      },
    }))

    const { screen } = await renderApp('/alerts')
    await expect.element(screen.getByText('5.00% (500 bps)')).toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '一键发送测试' }))
    await expect
      .element(screen.getByTestId('alert-test-result'))
      .toHaveTextContent(/HTTP 200/)

    blockSsrf = true
    await userEvent.click(screen.getByRole('button', { name: '一键发送测试' }))
    await expect
      .element(screen.getByTestId('alert-test-result'))
      .toHaveTextContent(/ssrf_blocked/)

    await userEvent.click(screen.getByRole('button', { name: '新建告警规则' }))
    const dialog = screen.getByRole('dialog', { name: '新建告警规则' })
    await userEvent.fill(dialog.getByLabelText('金额阈值（USD）'), '15.00')
    await userEvent.fill(
      dialog.getByLabelText('Webhook URL（选填）'),
      'https://hooks.example.test/low-balance'
    )
    await userEvent.click(dialog.getByRole('button', { name: '创建规则' }))

    await vi.waitFor(() =>
      expect(
        clientServer.requestsTo(`POST /orgs/${orgId}/alerts`)
      ).toHaveLength(1)
    )
    expect(
      clientServer.requestsTo(`POST /orgs/${orgId}/alerts`)[0]?.body
    ).toMatchObject({
      kind: 'LOW_BALANCE',
      threshold_atoms: '15000000000',
      webhook_url: 'https://hooks.example.test/low-balance',
      cooldown_seconds: 3600,
      enabled: true,
    })

    await userEvent.click(screen.getByRole('tab', { name: '投递记录' }))
    await expect.element(screen.getByText('已送达')).toBeVisible()
    await expect.element(screen.getByText('200')).toBeVisible()
  })
})
