import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

describe('Account Security, Org Allocations, Extended Settings & Overview Analytics', () => {
  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
  })

  it('updates admin profile/password and revokes another active session on /account', async () => {
    const otherSessionId = '78787878-7878-4787-8787-787878787802'
    let sessions = [
      {
        id: testSession.session.id,
        audience: 'admin' as const,
        ip: '127.0.0.1',
        user_agent: 'Chromium Test',
        current: true,
        expires_at: '2027-01-01T00:00:00.000Z',
        created_at: '2026-12-22T00:00:00.000Z',
      },
      {
        id: otherSessionId,
        audience: 'admin' as const,
        ip: '198.51.100.42',
        user_agent: 'Safari macOS',
        current: false,
        expires_at: '2027-01-01T00:00:00.000Z',
        created_at: '2026-12-21T10:00:00.000Z',
      },
    ]

    adminServer.on('GET /auth/sessions', () => ({ body: { items: sessions } }))
    adminServer.on('PATCH /auth/me', ({ body }) => {
      const input = body as { name?: string }
      return {
        body: {
          user: {
            ...testSession.user,
            name: input.name ?? testSession.user.name,
          },
          session: testSession.session,
          password_updated: true,
          revoked_other_sessions: 1,
        },
      }
    })
    adminServer.on(`DELETE /auth/sessions/${otherSessionId}`, () => {
      sessions = sessions.filter((item) => item.id !== otherSessionId)
      return { body: { revoked: true, session_id: otherSessionId } }
    })

    const { screen } = await renderApp('/account')

    await expect.element(screen.getByText('198.51.100.42')).toBeVisible()
    await userEvent.fill(screen.getByLabelText('显示名称'), 'Ada SuperAdmin')
    await userEvent.fill(
      screen.getByLabelText('当前密码（改密必填）'),
      'oldPassword123'
    )
    await userEvent.fill(
      screen.getByLabelText('新密码（至少 8 位，留空不改）'),
      'newSecurePass456'
    )
    await userEvent.click(
      screen.getByRole('switch', {
        name: /保存后吊销其他所有活跃会话/,
      })
    )
    await userEvent.click(screen.getByRole('button', { name: '保存账号变更' }))

    const patchReqs = adminServer.requestsTo('PATCH /auth/me')
    expect(patchReqs).toHaveLength(1)
    expect(patchReqs[0]?.body).toEqual({
      name: 'Ada SuperAdmin',
      current_password: 'oldPassword123',
      new_password: 'newSecurePass456',
      revoke_other_sessions: true,
    })

    await expect.element(screen.getByText('当前设备')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '踢出会话' }))
    expect(
      adminServer.requestsTo(`DELETE /auth/sessions/${otherSessionId}`)
    ).toHaveLength(1)
  })

  it('manages org member allocations, member suspension, and customer_group_id from /orgs', async () => {
    const orgId = '91919191-9191-4919-8919-919191919101'
    const memberUserId = '92929292-9292-4929-8929-929292929201'
    const allocId = '93939393-9393-4939-8939-939393939301'
    let allocs: Array<Record<string, unknown>> = []
    let memberSuspended = false

    adminServer.on('GET /orgs', () => ({
      body: {
        items: [
          {
            id: orgId,
            name: 'Enterprise Team',
            slug: 'enterprise-team',
            kind: 'TEAM',
            settlement_currency: 'USD',
            customer_group_id: 'vip-gold',
            referral_code: 'ENT',
            referred_by_org_id: null,
            min_balance_atoms: '0',
            max_concurrency: 100,
            disabled: false,
            created_at: '2026-12-01T00:00:00.000Z',
            cash_atoms: '500000000000',
            balance_version: '1',
            frozen_debt: false,
            member_count: 1,
            active_allocation_count: allocs.length,
            total_allocated_atoms: allocs.length > 0 ? '25000000000' : '0',
          },
        ],
      },
    }))
    adminServer.on(`GET /orgs/${orgId}/members`, () => ({
      body: {
        items: [
          {
            organization_id: orgId,
            user_id: memberUserId,
            role: 'MEMBER',
            suspended: memberSuspended,
            email: 'dev@enterprise.test',
            name: 'Dev One',
            created_at: '2026-12-02T00:00:00.000Z',
            api_key_count: 1,
            allocation_id: allocs.length > 0 ? allocId : null,
            allocated_atoms: allocs.length > 0 ? '25000000000' : null,
            spent_atoms: allocs.length > 0 ? '0' : null,
            remaining_atoms: allocs.length > 0 ? '25000000000' : null,
            allocation_expires_at: null,
          },
        ],
      },
    }))
    adminServer.on(
      `PATCH /orgs/${orgId}/members/${memberUserId}`,
      ({ body }) => {
        const payload = body as { suspended?: boolean }
        if (payload.suspended !== undefined) memberSuspended = payload.suspended
        return {
          body: {
            member: {
              organization_id: orgId,
              user_id: memberUserId,
              role: 'MEMBER',
              suspended: memberSuspended,
              created_at: '2026-12-02T00:00:00.000Z',
            },
          },
        }
      }
    )
    adminServer.on(`GET /orgs/${orgId}/allocations`, () => ({
      body: {
        items: allocs,
        budget_summary: {
          currency: 'USD',
          wallet_available_atoms: '500000000000',
          cash_atoms: '500000000000',
          frozen_debt: false,
          active_allocation_count: allocs.length,
          total_allocated_atoms: allocs.length > 0 ? '25000000000' : '0',
          total_allocation_spent_atoms: '0',
          total_allocation_remaining_atoms:
            allocs.length > 0 ? '25000000000' : '0',
          overallocated: false,
        },
      },
    }))
    adminServer.on(`POST /orgs/${orgId}/allocations`, () => {
      allocs = [
        {
          id: allocId,
          organization_id: orgId,
          user_id: memberUserId,
          user_email: 'dev@enterprise.test',
          user_name: 'Dev One',
          currency: 'USD',
          allocated_atoms: '25000000000',
          spent_atoms: '0',
          remaining_atoms: '25000000000',
          expires_at: null,
          revoked_at: null,
          revoked_by_user_id: null,
          reason: '月度研发配额',
          allocation_version: '1',
          created_at: '2026-12-22T09:00:00.000Z',
        },
      ]
      return { status: 201, body: { allocation: allocs[0] } }
    })
    adminServer.on(`DELETE /orgs/${orgId}/allocations/${allocId}`, () => {
      allocs = []
      return { body: { revoked: true, allocation: { id: allocId } } }
    })

    const { screen } = await renderApp('/orgs')
    await expect.element(screen.getByText('组:vip-gold')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '成员配额' }))
    await userEvent.fill(screen.getByLabelText('配额上限（USD）'), '25')
    await userEvent.fill(
      screen.getByLabelText('分配原因（可选）'),
      '月度研发配额'
    )
    await userEvent.click(screen.getByRole('button', { name: '分配配额' }))

    await expect
      .element(screen.getByText('dev@enterprise.test', { exact: true }))
      .toBeVisible()
    await expect.element(screen.getByText('$25.00').first()).toBeVisible()

    await userEvent.click(screen.getByRole('tab', { name: /成员与权限/ }))
    await userEvent.click(screen.getByRole('button', { name: '暂停' }))
    expect(
      adminServer.requestsTo(`PATCH /orgs/${orgId}/members/${memberUserId}`)
    ).toHaveLength(1)

    await userEvent.click(screen.getByRole('tab', { name: /成员配额/ }))
    await userEvent.click(screen.getByRole('button', { name: '吊销配额' }))
    await userEvent.click(screen.getByRole('button', { name: '确认吊销' }))
    expect(
      adminServer.requestsTo(`DELETE /orgs/${orgId}/allocations/${allocId}`)
    ).toHaveLength(1)
  })

  it('saves extended SMTP, risk & usage-monitor settings on /settings and displays overview action items', async () => {
    adminServer.on('GET /settings', () => ({
      body: {
        settings: {
          default_settlement_currency: 'USD',
          reporting_base_currency: 'USD',
          points_per_usd: 1000,
          signup_bonus_usd_atoms: '0',
          signup_bonus_cny_atoms: '0',
          signup_bonus_points_atoms: '0',
          referral_rate_bps: 500,
          global_min_balance_usd_atoms: '0',
          global_min_balance_cny_atoms: '0',
          global_min_balance_points_atoms: '0',
          default_min_balance_atoms: '0',
          reservation_output_cap_tokens: 16_384,
          smtp_enabled: false,
          smtp_host: 'smtp.old.test',
          smtp_port: 587,
          smtp_user: 'mailer',
          smtp_pass_configured: true,
          smtp_from: 'noreply@old.test',
          smtp_secure: false,
          usage_monitor_error_burst_threshold: 50,
          usage_monitor_spend_spike_multiplier: 5,
          usage_monitor_high_reject_rate_bps: 3000,
          usage_monitor_high_reject_min_requests: 20,
        },
        effective_fx: {
          usd_to_points: {
            rate_numerator: '1000',
            rate_denominator: '1',
            source: 'fx_rate_versions',
            effective_from: '2026-12-01T00:00:00.000Z',
          },
          usd_to_cny: {
            rate_numerator: '725',
            rate_denominator: '100',
            source: 'fx_rate_versions',
            effective_from: '2026-12-01T00:00:00.000Z',
          },
        },
      },
    }))
    adminServer.on('GET /mail-jobs', () => ({ body: { items: [] } }))
    adminServer.on('PATCH /settings', ({ body }) => ({
      body: {
        settings: body,
        effective_fx: {
          usd_to_points: {
            rate_numerator: String(
              (body as { points_per_usd?: number }).points_per_usd ?? 1000
            ),
            rate_denominator: '1',
            source: 'fx_rate_versions',
            effective_from: '2026-12-22T00:00:00.000Z',
          },
          usd_to_cny: {
            rate_numerator: '725',
            rate_denominator: '100',
            source: 'fx_rate_versions',
            effective_from: '2026-12-01T00:00:00.000Z',
          },
        },
      },
    }))

    const { router, screen } = await renderApp('/settings')
    await expect
      .element(screen.getByText('当前生效核心汇率（以「币种与汇率」为准）'))
      .toBeVisible()
    await expect.element(screen.getByText('1 USD = 1000 POINTS')).toBeVisible()
    await expect.element(screen.getByText('1 USD = 7.25 CNY')).toBeVisible()
    await expect.element(screen.getByText('汇率版本表').first()).toBeVisible()
    expect(screen.getByText(/cny_per_usd_bps/).query()).toBeNull()
    expect(screen.getByText(/points_per_usd/).query()).toBeNull()

    await userEvent.fill(screen.getByLabelText('每 1 USD 对应积分数'), '2000')
    await userEvent.click(screen.getByRole('button', { name: '保存基础设置' }))

    await vi.waitFor(() =>
      expect(adminServer.requestsTo('PATCH /settings')).toHaveLength(1)
    )
    const generalPayload = adminServer.requestsTo('PATCH /settings')[0]
      ?.body as Record<string, unknown>
    expect(generalPayload).toMatchObject({ points_per_usd: 2000 })
    expect(Object.hasOwn(generalPayload, 'cny_per_usd_bps')).toBe(false)
    expect(Object.hasOwn(generalPayload, 'smtp_host')).toBe(false)

    await router.navigate({ to: '/settings/risk' })
    await expect
      .element(screen.getByLabelText('预扣输出 Token 上限'))
      .toHaveValue(16_384)
    await userEvent.click(screen.getByRole('button', { name: '保存风控策略' }))

    await vi.waitFor(() =>
      expect(adminServer.requestsTo('PATCH /settings')).toHaveLength(2)
    )
    const riskPayload = adminServer.requestsTo('PATCH /settings')[1]
      ?.body as Record<string, unknown>
    expect(riskPayload).toMatchObject({
      reservation_output_cap_tokens: 16_384,
    })
    expect(Object.hasOwn(riskPayload, 'smtp_host')).toBe(false)

    await router.navigate({ to: '/settings/mail' })
    await expect.element(screen.getByText('已配置 SMTP 密码')).toBeVisible()
    await expect
      .element(screen.getByRole('link', { name: '查看投递日志' }))
      .toBeVisible()
    expect(screen.getByText(/smtp_host/).query()).toBeNull()
    expect(adminServer.requestsTo('GET /mail-jobs')).toHaveLength(0)
    await userEvent.click(
      screen.getByRole('switch', { name: '启用 SMTP 邮件投递' })
    )
    await userEvent.fill(screen.getByLabelText('SMTP 主机'), 'smtp.new.test')
    await userEvent.click(screen.getByRole('button', { name: '保存邮件配置' }))

    await vi.waitFor(() =>
      expect(adminServer.requestsTo('PATCH /settings')).toHaveLength(3)
    )
    const mailPayload = adminServer.requestsTo('PATCH /settings')[2]
      ?.body as Record<string, unknown>
    expect(mailPayload).toMatchObject({
      smtp_enabled: true,
      smtp_host: 'smtp.new.test',
    })
    expect(Object.hasOwn(mailPayload, 'smtp_pass')).toBe(false)
    expect(Object.hasOwn(mailPayload, 'points_per_usd')).toBe(false)

    adminServer.on('GET /quickstart/status', () => ({
      body: {
        initialized: true,
        has_super_admin: true,
        has_channel: true,
        has_model: true,
      },
    }))
    adminServer.on('GET /dashboard/overview', () => ({
      body: {
        from: '2026-11-22',
        to: '2026-12-22',
        reporting_base_currency: 'USD',
        revenue_by_currency: {},
        usd_summary: {
          points_per_usd: '1000',
          net_customer_revenue_usd_atoms: '0',
          supplier_cost_usd_atoms: '0',
          gross_margin_usd_atoms: '0',
        },
        organizations: { total: 1, active: 1, disabled: 0, frozen_debt: 0 },
        channel_health: {
          channels_total: 1,
          channels_enabled: 1,
          channels_auto_disabled: 0,
          keys_total: 1,
          keys_healthy: 1,
          keys_cooling_down: 0,
          keys_disabled: 0,
        },
      },
    }))
    adminServer.on('GET /overview/action-items', () => ({
      body: {
        total_count: 1,
        counts: {
          unhealthy_channels: 1,
          manual_review_async_tasks: 0,
          open_usage_monitor_findings: 0,
          frozen_debt_organizations: 0,
        },
        unhealthy_channels: [
          {
            channel_id: '11111111-1111-4111-8111-111111111101',
            channel_name: 'Unhealthy Provider',
            provider_preset: 'openai',
            enabled: true,
            auto_disabled_reason: null,
            forced_status: null,
            enabled_keys: 1,
            healthy_keys: 0,
            cooled_keys: 1,
            issue: 'all_keys_cooled',
          },
        ],
        manual_review_async_tasks: [],
        open_usage_monitor_findings: [],
        frozen_debt_organizations: [],
      },
    }))
    adminServer.on('GET /analytics/timeseries', ({ params }) => ({
      body: {
        from: '2026-11-22',
        to: '2026-12-22',
        group_by: (params.group_by as string) ?? 'day',
        reporting_base_currency: 'USD',
        timeseries: [],
        breakdown: [
          {
            key: 'gpt-4o',
            label: params.group_by === 'model' ? 'openai/gpt-4o' : '2026-12-22',
            secondary_label: null,
            currency: null,
            request_count: '42',
            error_count: '0',
            input_tokens: '1000',
            output_tokens: '500',
            customer_cost_atoms: '1000000000',
            refunded_atoms: '0',
            net_revenue_atoms: '1000000000',
            supplier_cost_usd_atoms: '500000000',
            subsidy_atoms: '0',
            net_revenue_reporting_atoms: '1000000000',
            supplier_cost_reporting_atoms: '500000000',
            gross_margin_reporting_atoms: '500000000',
            subsidy_reporting_atoms: '0',
          },
        ],
        totals: {
          request_count: '42',
          error_count: '0',
          input_tokens: '1000',
          output_tokens: '500',
          supplier_cost_usd_atoms: '500000000',
          net_revenue_reporting_atoms: '1000000000',
          supplier_cost_reporting_atoms: '500000000',
          gross_margin_reporting_atoms: '500000000',
          subsidy_reporting_atoms: '0',
        },
      },
    }))

    const { screen: ovScreen } = await renderApp('/')
    await expect.element(ovScreen.getByText('异常渠道 1')).toBeVisible()
    await userEvent.click(
      ovScreen.getByRole('button', { name: /展开待办抽屉/ })
    )
    await expect.element(ovScreen.getByText('Unhealthy Provider')).toBeVisible()
    await userEvent.keyboard('{Escape}')
    await userEvent.click(ovScreen.getByRole('button', { name: '按模型' }))
    await expect.element(ovScreen.getByText('openai/gpt-4o')).toBeVisible()
  })
})
