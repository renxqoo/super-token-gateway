import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

const requestId = '77777777-7777-4777-8777-777777777777'

function serveRequest(
  holdState: string,
  attemptState: string,
  supplierLeaseId: string | null = null
) {
  adminServer.on(`GET /finance/requests/${requestId}`, () => ({
    body: {
      hold: {
        requestId,
        billing_account_id: '88888888-8888-4888-8888-888888888888',
        operation: 'chat',
        model: 'demo',
        heldAtoms: '0',
        creditAtoms: '0',
        supplierLeaseId,
        supplierHolds: [
          {
            attempt_id: '99999999-9999-4999-8999-999999999999',
            account_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            channel_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            currency: 'USD',
            held_atoms: '0',
            state: attemptState,
          },
        ],
        state: holdState,
        expiresAt: '2026-05-06T07:08:09.000Z',
        createdAt: '2026-05-06T07:08:09.000Z',
        closedAt: null,
        reconciliationStartedAt: null,
      },
      charge: null,
      entries: [],
    },
  }))
}

async function attemptButton() {
  const { screen } = await renderApp(`/requests/${requestId}`)
  return screen.getByRole('button', { name: '处理', exact: true })
}

describe('resolving an upstream attempt', () => {
  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
  })

  it.each([
    ['UNKNOWN', 'UNKNOWN'],
    ['SETTLED', 'UNKNOWN'],
  ])(
    'is available for a %s request with an %s attempt',
    async (hold, attempt) => {
      serveRequest(hold, attempt)

      await expect.element(await attemptButton()).toBeEnabled()
    }
  )

  it.each([
    ['UNKNOWN', 'RELEASED'],
    ['SETTLED', 'SETTLED'],
    ['HELD', 'UNKNOWN'],
  ])(
    'is blocked for a %s request with a %s attempt that the backend would reject',
    async (hold, attempt) => {
      serveRequest(hold, attempt)

      await expect.element(await attemptButton()).toBeDisabled()
    }
  )

  it('is blocked while a supplier lease owns the hold', async () => {
    serveRequest('UNKNOWN', 'UNKNOWN', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc')

    await expect.element(await attemptButton()).toBeDisabled()
  })
})
