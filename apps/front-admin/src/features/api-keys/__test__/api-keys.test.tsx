import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

describe('Global API Keys internal isolation & organization_id deep link', () => {
  const externalOrgId = '33000000-0000-4000-8000-000000000001'
  const internalOrgId = '33000000-0000-4000-8000-000000000002'

  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)

    adminServer.on('GET /orgs', ({ params }) => {
      const items = [
        {
          id: externalOrgId,
          name: 'Acme External',
          slug: 'acme-ext',
          kind: 'TEAM',
          settlement_currency: 'USD',
          referral_code: 'EXTREF',
          referred_by_org_id: null,
          min_balance_atoms: '0',
          max_concurrency: 50,
          is_internal: false,
          disabled: false,
          created_at: '2026-12-20T00:00:00.000Z',
          cash_atoms: '10000000000',
          balance_version: '1',
          frozen_debt: false,
        },
        {
          id: internalOrgId,
          name: 'Admin Internal Sandbox',
          slug: 'admin-sandbox',
          kind: 'PERSONAL',
          settlement_currency: 'USD',
          referral_code: 'INTREF',
          referred_by_org_id: null,
          min_balance_atoms: '0',
          max_concurrency: 20,
          is_internal: true,
          disabled: false,
          created_at: '2026-12-19T00:00:00.000Z',
          cash_atoms: '5000000000',
          balance_version: '1',
          frozen_debt: false,
        },
      ].filter((org) => params.include_internal === 'true' || !org.is_internal)
      return { body: { items, next_cursor: null, total: items.length } }
    })

    adminServer.on('GET /api-keys', ({ params }) => {
      const allKeys = [
        {
          id: '33000000-0000-4000-8000-000000000101',
          organization_id: externalOrgId,
          organization_name: 'Acme External',
          organization_slug: 'acme-ext',
          organization_currency: 'USD',
          organization_kind: 'TEAM' as const,
          organization_is_internal: false,
          created_by_user_id: null,
          member_user_id: null,
          name: 'Production Key',
          key_prefix: 'sk_live_prod',
          allowed_models: null,
          tags: ['prod'],
          rpm_limit: 120,
          tpm_limit: 100000,
          max_concurrency: 10,
          spend_limit_atoms: null,
          spend_limit_window: null,
          enabled: true,
          revoked_at: null,
          expires_at: null,
          last_used_at: null,
          created_at: '2026-12-21T00:00:00.000Z',
        },
        {
          id: '33000000-0000-4000-8000-000000000102',
          organization_id: internalOrgId,
          organization_name: 'Admin Internal Sandbox',
          organization_slug: 'admin-sandbox',
          organization_currency: 'USD',
          organization_kind: 'PERSONAL' as const,
          organization_is_internal: true,
          created_by_user_id: null,
          member_user_id: null,
          name: 'Internal Debug Key',
          key_prefix: 'sk_live_dbg',
          allowed_models: null,
          tags: [],
          rpm_limit: 60,
          tpm_limit: null,
          max_concurrency: null,
          spend_limit_atoms: null,
          spend_limit_window: null,
          enabled: true,
          revoked_at: null,
          expires_at: null,
          last_used_at: null,
          created_at: '2026-12-20T00:00:00.000Z',
        },
      ]

      const includeInternal =
        params.include_internal === 'true' || Boolean(params.organization_id)
      const items = allKeys.filter((k) => {
        if (!includeInternal && k.organization_is_internal) return false
        if (
          params.organization_id &&
          k.organization_id !== params.organization_id
        ) {
          return false
        }
        return true
      })
      return { body: { items, next_cursor: null, total: items.length } }
    })
  })

  it('symptom: P1-4 hides internal account keys by default, toggles include_internal, and renders customer kind badges', async () => {
    const { screen } = await renderApp('/api-keys')

    await expect.element(screen.getByText('Production Key')).toBeVisible()
    await expect
      .element(screen.getByText('组织客户', { exact: true }))
      .toBeVisible()
    expect(screen.getByText('Internal Debug Key').query()).toBeNull()
    expect(
      adminServer.requestsTo('GET /api-keys')[0]?.params.include_internal
    ).toBeUndefined()

    await userEvent.click(screen.getByLabelText('显示内部调试账户'))

    await vi.waitFor(() =>
      expect(
        adminServer
          .requestsTo('GET /api-keys')
          .some((req) => req.params.include_internal === 'true')
      ).toBe(true)
    )
    await expect.element(screen.getByText('Internal Debug Key')).toBeVisible()
    await expect
      .element(screen.getByText('个人客户', { exact: true }))
      .toBeVisible()
    await expect
      .element(screen.getByText('内部调试', { exact: true }))
      .toBeVisible()
  })

  it('applies organization_id URL deep link and clears it via dismissible filter badge', async () => {
    const { screen, router } = await renderApp(
      `/api-keys?organization_id=${internalOrgId}`
    )

    await expect.element(screen.getByText('Internal Debug Key')).toBeVisible()
    await expect
      .element(screen.getByText(/已按客户筛选：Admin Internal Sandbox/))
      .toBeVisible()
    expect(screen.getByText('Production Key').query()).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: '移除客户筛选' }))

    await vi.waitFor(() => expect(router.state.location.href).toBe('/api-keys'))
    await expect.element(screen.getByText('Production Key')).toBeVisible()
  })

  it('symptom: P3-11 labels revoked API key action as 查看 and opens dialog in read-only mode without save button', async () => {
    const revokedId = '33000000-0000-4000-8000-000000000199'
    adminServer.on('GET /api-keys', () => ({
      body: {
        items: [
          {
            id: revokedId,
            organization_id: externalOrgId,
            organization_name: 'Acme External',
            organization_slug: 'acme-ext',
            organization_currency: 'USD',
            organization_kind: 'TEAM' as const,
            organization_is_internal: false,
            created_by_user_id: null,
            member_user_id: null,
            name: 'Revoked Legacy Key',
            key_prefix: 'sk_live_rev',
            allowed_models: ['openai/gpt-4o'],
            tags: ['legacy'],
            rpm_limit: 60,
            tpm_limit: null,
            max_concurrency: null,
            spend_limit_atoms: null,
            spend_limit_window: null,
            total_spend_atoms: '500000000',
            enabled: false,
            disabled_by_admin: true,
            revoked_at: '2026-12-22T00:00:00.000Z',
            expires_at: null,
            last_used_at: null,
            created_at: '2026-12-20T00:00:00.000Z',
          },
        ],
        next_cursor: null,
        total: 1,
      },
    }))

    const { screen } = await renderApp('/api-keys')
    await expect.element(screen.getByText('Revoked Legacy Key')).toBeVisible()
    await expect.element(screen.getByText(/累计消费 \$0\.50/)).toBeVisible()
    expect(screen.getByRole('button', { name: '编辑' }).query()).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: '查看' }))
    await expect
      .element(screen.getByRole('heading', { name: /查看 API Key/ }))
      .toBeVisible()
    await expect
      .element(screen.getByLabelText('密钥名称', { exact: true }))
      .toBeDisabled()
    await expect
      .element(screen.getByLabelText('标签（逗号分隔）', { exact: true }))
      .toBeDisabled()
    expect(screen.getByRole('button', { name: '保存变更' }).query()).toBeNull()
    expect(
      screen.getByRole('button', { name: '移除模型 openai/gpt-4o' }).query()
    ).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: '关闭' }).first())
    expect(adminServer.requestsTo(`PATCH /api-keys/${revokedId}`)).toHaveLength(
      0
    )
  })
})
