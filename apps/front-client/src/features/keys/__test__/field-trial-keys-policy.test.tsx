import '@/styles/index.css'
import { clientServer, testSession } from '@/test-utils/client-server'
import { renderApp } from '@/test-utils/render-app'
import { resetCurrencyRegistry } from '@gateway/console-ui/lib/currency-registry'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { type ApiKeyRecord } from '@/api/keys'
import { type OrgMemberRole } from '@/api/orgs'
import { useAuthStore } from '@/stores/auth-store'
import { useWorkspaceStore } from '@/stores/workspace-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/client-server')
  return { clientApiOrigin: '', http }
})

const orgId = '20000000-0000-4000-8000-000000000311'
const keyId = '50000000-0000-4000-8000-000000000311'

function seedTeamWorkspace(options: {
  role: OrgMemberRole
  allowMemberKeyCreation: boolean
  initialKeys: ApiKeyRecord[]
}) {
  useAuthStore.getState().setSession(testSession)
  useWorkspaceStore.getState().setOrg(orgId)
  const keys = options.initialKeys.map((item) => ({ ...item }))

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
          name: 'Policy Team',
          slug: 'policy-team',
          kind: 'TEAM',
          settlement_currency: 'USD',
          referral_code: options.role === 'MEMBER' ? null : 'REF-POL',
          referred_by_org_id: null,
          min_balance_atoms: '0',
          max_concurrency: 20,
          allow_member_key_creation: options.allowMemberKeyCreation,
          disabled: false,
          created_at: '2026-12-01T00:00:00.000Z',
          member_role: options.role,
        },
      ],
    },
  }))
  clientServer.on(`GET /orgs/${orgId}/wallet`, () => ({
    body: {
      organization_id: orgId,
      currency: 'USD',
      cash_atoms: '10000000000',
      grant_atoms: '0',
      grant_remaining_atoms: '0',
      subscription_atoms: '0',
      subscription_remaining_atoms: '0',
      available_atoms: '10000000000',
      reserved_atoms: '0',
      frozen_debt: false,
      debt_atoms: '0',
      balance_version: '1',
      updated_at: '2026-12-01T00:00:00.000Z',
      grants: [],
    },
  }))
  clientServer.on('GET /models', () => ({ body: { items: [] } }))
  clientServer.on(`GET /orgs/${orgId}/members`, () => ({
    body: {
      items: [
        {
          organization_id: orgId,
          user_id: testSession.user.id,
          role: options.role,
          email: testSession.user.email,
          name: testSession.user.name,
          created_at: '2026-12-01T00:00:00.000Z',
        },
      ],
    },
  }))
  clientServer.on(`GET /orgs/${orgId}/allocations`, () => ({
    body: {
      items: [
        {
          id: '75000000-0000-4000-8000-000000000311',
          organization_id: orgId,
          user_id: testSession.user.id,
          currency: 'USD',
          allocated_atoms: '10000000000',
          spent_atoms: '0',
          remaining_atoms: '10000000000',
          expires_at: null,
          revoked_at: null,
          revoked_by_user_id: null,
          reason: null,
          allocation_version: '1',
          created_at: '2026-12-01T00:00:00.000Z',
        },
      ],
    },
  }))
  clientServer.on(`GET /orgs/${orgId}/api-keys`, () => ({
    body: { items: keys.map((item) => ({ ...item })) },
  }))
  clientServer.on(`PATCH /orgs/${orgId}/api-keys/${keyId}`, ({ body }) => {
    const patch = body as Partial<ApiKeyRecord>
    const target = keys.find((item) => item.id === keyId)
    if (target) {
      Object.assign(target, patch)
    }
    return { body: { api_key: target } }
  })
}

beforeEach(() => {
  clientServer.reset()
  useAuthStore.getState().clear()
  useWorkspaceStore.getState().reset()
  resetCurrencyRegistry()
})

describe('field trial API keys reversible disable/enable and member policy controls', () => {
  it('symptom: API keys cannot be reversibly disabled and re-enabled via dropdown or edit dialog', async () => {
    seedTeamWorkspace({
      role: 'OWNER',
      allowMemberKeyCreation: true,
      initialKeys: [
        {
          id: keyId,
          organization_id: orgId,
          created_by_user_id: testSession.user.id,
          member_user_id: null,
          name: 'Toggleable Key',
          key_prefix: 'sk_live_tog',
          allowed_models: null,
          rpm_limit: null,
          tpm_limit: null,
          max_concurrency: null,
          spend_limit_atoms: null,
          spend_limit_window: null,
          enabled: true,
          disabled_by_admin: false,
          revoked_at: null,
          expires_at: null,
          last_used_at: null,
          created_at: '2026-12-01T00:00:00.000Z',
        },
      ],
    })

    const { screen } = await renderApp('/keys')
    await expect.element(screen.getByText('Toggleable Key')).toBeVisible()
    await expect
      .element(screen.getByText('启用', { exact: true }))
      .toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '更多操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '禁用' }))

    await vi.waitFor(() =>
      expect(
        clientServer.requestsTo(`PATCH /orgs/${orgId}/api-keys/${keyId}`)
      ).toHaveLength(1)
    )
    expect(
      clientServer.requestsTo(`PATCH /orgs/${orgId}/api-keys/${keyId}`)[0]?.body
    ).toEqual({ enabled: false })
    await expect.element(screen.getByText('已禁用')).toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '更多操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '启用' }))

    await vi.waitFor(() =>
      expect(
        clientServer.requestsTo(`PATCH /orgs/${orgId}/api-keys/${keyId}`)
      ).toHaveLength(2)
    )
    expect(
      clientServer.requestsTo(`PATCH /orgs/${orgId}/api-keys/${keyId}`)[1]?.body
    ).toEqual({ enabled: true })

    await userEvent.click(screen.getByRole('button', { name: '更多操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '编辑' }))
    const dialog = screen.getByRole('dialog', { name: '编辑 API Key' })
    const switchEl = dialog.getByRole('switch', { name: '启用状态' })
    await expect.element(switchEl).toBeChecked()
    await userEvent.click(switchEl)
    await userEvent.click(dialog.getByRole('button', { name: '保存修改' }))

    await vi.waitFor(() =>
      expect(
        clientServer.requestsTo(`PATCH /orgs/${orgId}/api-keys/${keyId}`)
      ).toHaveLength(3)
    )
    expect(
      clientServer.requestsTo(`PATCH /orgs/${orgId}/api-keys/${keyId}`)[2]?.body
    ).toMatchObject({ enabled: false })
  })

  it('symptom: MEMBER can attempt to re-enable admin-disabled key or create key when policy forbids it', async () => {
    seedTeamWorkspace({
      role: 'MEMBER',
      allowMemberKeyCreation: false,
      initialKeys: [
        {
          id: keyId,
          organization_id: orgId,
          created_by_user_id: testSession.user.id,
          member_user_id: testSession.user.id,
          name: 'Admin Locked Key',
          key_prefix: 'sk_live_lock',
          allowed_models: null,
          rpm_limit: null,
          tpm_limit: null,
          max_concurrency: null,
          spend_limit_atoms: null,
          spend_limit_window: null,
          enabled: false,
          disabled_by_admin: true,
          revoked_at: null,
          expires_at: null,
          last_used_at: null,
          created_at: '2026-12-01T00:00:00.000Z',
        },
      ],
    })

    const { screen } = await renderApp('/keys')
    const createBtn = screen.getByRole('button', { name: '创建 API Key' })
    await expect.element(createBtn).toBeDisabled()
    await expect
      .element(screen.getByTestId('member-key-creation-blocked-alert'))
      .toHaveTextContent(
        '当前组织策略已禁止普通成员自主创建密钥，请联系组织管理员代建'
      )

    await expect
      .element(
        screen.getByText('该密钥已被管理员禁用，请联系组织管理员恢复').first()
      )
      .toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '更多操作' }))
    const enableMenuItem = screen.getByRole('menuitem', { name: '启用' })
    await expect
      .element(enableMenuItem)
      .toHaveAttribute('aria-disabled', 'true')
    await userEvent.click(screen.getByRole('menuitem', { name: '编辑' }))

    const dialog = screen.getByRole('dialog', { name: '编辑 API Key' })
    await expect
      .element(dialog.getByRole('switch', { name: '启用状态' }))
      .toBeDisabled()
    await expect
      .element(dialog.getByText('该密钥已被管理员禁用，请联系组织管理员恢复'))
      .toBeVisible()
  })
})
