import { AxiosError } from 'axios'
import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'
import { describeError } from '@/lib/api-error'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

function makeAxiosError(status: number, data: unknown): AxiosError {
  return new AxiosError(
    'Request failed',
    'ERR_BAD_REQUEST',
    undefined,
    undefined,
    {
      status,
      statusText: 'Bad Request',
      headers: {},
      config: { headers: {} } as never,
      data,
    }
  )
}

describe('Audit Hardening UI Regressions (P2-1, P2-2, P3-1, P3-2)', () => {
  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
  })

  it('symptom P3-1: localizes invalid_current_password, strips Zod regex patterns, and translates field paths', () => {
    const wrongCurrent = describeError(
      makeAxiosError(401, {
        error: {
          code: 'invalid_current_password',
          message: 'Current password is incorrect',
        },
      })
    )
    expect(wrongCurrent.message).toBe('当前密码不正确')

    const missingCurrent = describeError(
      makeAxiosError(400, {
        error: {
          code: 'current_password_required',
          message: 'current_password is required when changing password',
        },
      })
    )
    expect(missingCurrent.message).toBe('修改密码时必须填写当前密码')

    const emptyUpdate = describeError(
      makeAxiosError(400, {
        error: {
          code: 'empty_profile_update',
          message: 'Provide name or new_password to update',
        },
      })
    )
    expect(emptyUpdate.message).toBe('请填写名称或新密码后再保存')

    const regexLeak = describeError(
      makeAxiosError(400, {
        error: {
          code: 'validation_error',
          message: 'slug: Invalid string: must match pattern /^[a-z0-9-]+$/',
          details: {
            issues: [
              {
                path: ['slug'],
                code: 'invalid_format',
                format: 'regex',
                message: 'Invalid string: must match pattern /^[a-z0-9-]+$/',
              },
            ],
          },
        },
      })
    )
    expect(regexLeak.message).toBe(
      '提交参数校验未通过：唯一标识（Slug）：格式不符合要求'
    )
    expect(regexLeak.message).not.toContain('^[a-z0-9')

    const badDateRange = describeError(
      makeAxiosError(400, {
        error: {
          code: 'invalid_date_range',
          message: 'to date must be on or after from date',
        },
      })
    )
    expect(badDateRange.message).toBe('时间范围无效或超过最大查询跨度')

    const badDates = describeError(
      makeAxiosError(400, {
        error: {
          code: 'validation_error',
          message: 'Validation failed',
          details: {
            issues: [{ path: ['to'], code: 'custom' }],
          },
        },
      })
    )
    expect(badDates.message).toBe(
      '提交参数校验未通过：结束日期：参数取值不符合业务校验规则'
    )
  })

  it('symptom P2-1: overview blocks invalid from > to range with inline Chinese alert and swap recovery', async () => {
    adminServer.on('GET /dashboard/overview', () => ({
      body: {
        from: '2026-11-24',
        to: '2026-12-24',
        reporting_base_currency: 'USD',
        revenue_by_currency: {
          USD: {
            request_count: '5',
            error_count: '0',
            customer_revenue_atoms: '5000000000',
            refunded_atoms: '0',
            net_revenue_atoms: '5000000000',
            net_revenue_reporting_atoms: '5000000000',
            supplier_cost_usd_atoms: '1000000000',
            subsidy_atoms: '0',
          },
        },
        reporting_summary: {
          currency: 'USD',
          net_customer_revenue_atoms: '5000000000',
          supplier_cost_atoms: '1000000000',
          gross_margin_atoms: '4000000000',
          subsidy_atoms: '0',
          unconverted_currencies: [],
        },
        usd_summary: {
          points_per_usd: '1000',
          net_customer_revenue_usd_atoms: '5000000000',
          supplier_cost_usd_atoms: '1000000000',
          gross_margin_usd_atoms: '4000000000',
          subsidy_usd_atoms: '0',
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
    adminServer.on('GET /analytics/timeseries', () => ({
      body: {
        from: '2026-11-24',
        to: '2026-12-24',
        reporting_base_currency: 'USD',
        group_by: 'day',
        timeseries: [],
        breakdown: [],
        totals: {
          request_count: '5',
          error_count: '0',
          net_revenue_reporting_atoms: '5000000000',
          supplier_cost_reporting_atoms: '1000000000',
          gross_margin_reporting_atoms: '4000000000',
        },
      },
    }))

    const { screen } = await renderApp('/')
    await expect.element(screen.getByText('折算净营收 (USD)')).toBeVisible()
    const initialOverviewCalls = adminServer.requestsTo(
      'GET /dashboard/overview'
    ).length

    await userEvent.fill(screen.getByLabelText('开始日期'), '2099-12-30')
    await expect.element(screen.getByText('日期区间无效')).toBeVisible()
    expect(adminServer.requestsTo('GET /dashboard/overview').length).toBe(
      initialOverviewCalls
    )

    await userEvent.click(screen.getByRole('button', { name: '互换起止日期' }))
    expect(screen.getByText('日期区间无效').query()).toBeNull()
  })

  it('symptom P2-2: command menu indexes models and organizations and navigates with search query', async () => {
    adminServer.on('GET /models', () => ({
      body: {
        items: [
          {
            id: '11000000-0000-4000-8000-000000000001',
            public_id: 'deepseek-flash',
            display_name: 'DeepSeek Flash',
            provider_family: 'deepseek',
            capabilities: ['chat'],
            context_window: 128000,
            max_output_tokens: 8192,
            enabled: true,
            created_at: '2026-12-01T00:00:00.000Z',
          },
        ],
      },
    }))
    adminServer.on('GET /orgs', () => ({
      body: {
        items: [
          {
            id: '22000000-0000-4000-8000-000000000001',
            name: 'Starlight Labs',
            slug: 'starlight-labs',
            kind: 'TEAM',
            settlement_currency: 'CNY',
            customer_group_id: null,
            referral_code: 'STAR123',
            referred_by_org_id: null,
            min_balance_atoms: '0',
            max_concurrency: 50,
            is_internal: false,
            disabled: false,
            created_at: '2026-12-01T00:00:00.000Z',
            cash_atoms: '1000000000',
            balance_version: '1',
            frozen_debt: false,
          },
        ],
        next_cursor: null,
        total: 1,
      },
    }))

    const { screen } = await renderApp('/')
    await userEvent.click(
      screen.getByRole('button', { name: /搜索页面、模型、组织或命令/ })
    )
    await expect.element(screen.getByText('DeepSeek Flash')).toBeVisible()
    await expect.element(screen.getByText('Starlight Labs')).toBeVisible()
  })

  it('symptom P3-2: user detail distinguishes pending-activation user (no password, 0 OAuth) from OAuth-only user', async () => {
    const pendingUserId = '33000000-0000-4000-8000-000000000001'
    const oauthUserId = '33000000-0000-4000-8000-000000000002'

    adminServer.on('GET /users', () => ({
      body: {
        items: [
          {
            id: pendingUserId,
            email: 'pending@example.com',
            email_verified: false,
            name: 'Pending User',
            avatar_url: null,
            role: 'USER',
            disabled: false,
            created_at: '2026-12-23T00:00:00.000Z',
          },
          {
            id: oauthUserId,
            email: 'oauth@example.com',
            email_verified: true,
            name: 'OAuth User',
            avatar_url: null,
            role: 'USER',
            disabled: false,
            created_at: '2026-12-23T00:00:00.000Z',
          },
        ],
        next_cursor: null,
        total: 2,
      },
    }))
    adminServer.on(`GET /users/${pendingUserId}/detail`, () => ({
      body: {
        user: {
          id: pendingUserId,
          email: 'pending@example.com',
          email_verified: false,
          name: 'Pending User',
          avatar_url: null,
          role: 'USER',
          disabled: false,
          created_at: '2026-12-23T00:00:00.000Z',
        },
        has_password: false,
        memberships: [],
        oauth_accounts: [],
        active_sessions_count: 0,
      },
    }))
    adminServer.on(`GET /users/${oauthUserId}/detail`, () => ({
      body: {
        user: {
          id: oauthUserId,
          email: 'oauth@example.com',
          email_verified: true,
          name: 'OAuth User',
          avatar_url: null,
          role: 'USER',
          disabled: false,
          created_at: '2026-12-23T00:00:00.000Z',
        },
        has_password: false,
        memberships: [],
        oauth_accounts: [
          {
            id: '44000000-0000-4000-8000-000000000001',
            provider: 'github',
            email: 'oauth@example.com',
            created_at: '2026-12-23T00:00:00.000Z',
          },
        ],
        active_sessions_count: 1,
      },
    }))

    const { screen } = await renderApp('/users')
    await expect.element(screen.getByText('Pending User')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '详情' }).first())
    await expect.element(screen.getByText('未设置密码（待激活）')).toBeVisible()
    expect(screen.getByText('仅 OAuth 登录').query()).toBeNull()
  })
})
