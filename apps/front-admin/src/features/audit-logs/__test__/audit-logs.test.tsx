import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

describe('Audit Logs actor/organization resolution and structured diff view', () => {
  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
  })

  it('symptom: P3-6 renders actor name/email/role badge, organization name/slug, and structured before->after diff table', async () => {
    const orgId = '66000000-0000-4000-8000-000000000001'
    adminServer.on('GET /audit-logs', () => ({
      body: {
        items: [
          {
            id: '66000000-0000-4000-8000-000000000010',
            actor_user_id: testSession.user.id,
            actor_email: 'ops-lead@gateway.test',
            actor_name: 'Ops Lead',
            actor_role: 'SUPER_ADMIN',
            organization_id: orgId,
            organization_name: 'Nebula Labs',
            organization_slug: 'nebula-labs',
            action: 'organization.update',
            target_type: 'organization',
            target_id: orgId,
            payload: {
              updated_fields: ['max_concurrency', 'allow_member_key_creation'],
              changes: {
                max_concurrency: { before: 50, after: 200 },
                allow_member_key_creation: { before: true, after: false },
              },
            },
            ip: '10.0.0.15',
            created_at: '2026-12-24T10:00:00.000Z',
          },
        ],
        next_cursor: null,
      },
    }))

    const { screen } = await renderApp('/audit-logs')

    await expect.element(screen.getByText('Ops Lead')).toBeVisible()
    await expect
      .element(screen.getByText('ops-lead@gateway.test'))
      .toBeVisible()
    await expect
      .element(screen.getByText('SUPER_ADMIN', { exact: true }))
      .toBeVisible()
    await expect.element(screen.getByText('· Nebula Labs')).toBeVisible()
    await expect.element(screen.getByText('nebula-labs')).toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '查看负载' }))

    await expect
      .element(screen.getByText('字段变更对照 (Before → After)'))
      .toBeVisible()
    await expect
      .element(
        screen.getByRole('cell', { name: 'max_concurrency', exact: true })
      )
      .toBeVisible()
    await expect
      .element(screen.getByRole('cell', { name: '50', exact: true }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('cell', { name: '200', exact: true }))
      .toBeVisible()
    await expect
      .element(
        screen.getByRole('cell', {
          name: 'allow_member_key_creation',
          exact: true,
        })
      )
      .toBeVisible()
    await expect
      .element(screen.getByRole('cell', { name: 'true', exact: true }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('cell', { name: 'false', exact: true }))
      .toBeVisible()
  })
})
