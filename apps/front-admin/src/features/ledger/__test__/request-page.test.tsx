import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { type RequestDiagnostics, type SupplierHold } from '@/api/finance'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

const requestId = '77777777-7777-4777-8777-777777777777'
const attemptId = '99999999-9999-4999-8999-999999999999'

function serveRequest(
  holdState: string,
  attemptState: string,
  supplierLeaseId: string | null = null,
  overrun?: SupplierHold['overrun'],
  diagnostics?: RequestDiagnostics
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
            attempt_id: attemptId,
            account_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            channel_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            currency: 'USD',
            held_atoms: '0',
            state: attemptState,
            overrun,
          },
        ],
        state: holdState,
        expiresAt: '2026-05-06T07:08:09.000Z',
        createdAt: '2026-05-06T07:08:09.000Z',
        closedAt: null,
        reconciliationStartedAt: null,
        reconciliationReason: diagnostics ? 'usage_missing' : null,
      },
      charge: null,
      entries: [],
      diagnostics,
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

  it('shows a confirmed upstream stop and client SSE failure alongside the accounting hold', async () => {
    serveRequest('UNKNOWN', 'UNKNOWN', null, undefined, {
      request: {
        outcome: 'failed',
        status: 502,
        client_http_status: 200,
        client_transport: 'sse',
        terminal_error_code: 'invalid_upstream_usage',
      },
      attempts: [
        {
          attempt_id: attemptId,
          order: 1,
          channel: 'minimax-openai',
          upstream_status: 200,
          terminal_event: '[DONE]',
          finish_reasons: [{ index: 0, category: 'length', reason: 'length' }],
          billing_usage: { status: 'missing' },
          reconciliation_reason: 'usage_missing',
        },
      ],
    })
    const { screen } = await renderApp(`/requests/${requestId}`)
    await expect
      .element(screen.getByText('候选 0 · 长度限制 · length'))
      .toBeVisible()
    await expect
      .element(screen.getByText('invalid_upstream_usage', { exact: true }))
      .toBeVisible()
    await expect
      .element(screen.getByText('客户对账原因', { exact: true }))
      .toBeVisible()
    await expect
      .element(screen.getByText('缺少上游用量', { exact: true }).first())
      .toBeVisible()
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

  it('shows and confirms a supplier overrun on an already settled request', async () => {
    const overrun = {
      supplier_cost_atoms: '40000000',
      excess_atoms: '30000000',
    }
    serveRequest('SETTLED', 'SETTLED', null, { ...overrun, state: 'PENDING' })
    const endpoint = `POST /finance/requests/${requestId}/attempts/${attemptId}/resolve`
    adminServer.on(endpoint, () => {
      serveRequest('SETTLED', 'SETTLED', null, {
        ...overrun,
        state: 'REVIEWED',
        confirmed_cost_atoms: '40000000',
        evidence_ref: 'supplier-invoice',
      })
      return { body: { replayed: false, state: 'SETTLED' } }
    })
    const { screen } = await renderApp(`/requests/${requestId}`)
    await expect.element(screen.getByText('超预扣待复核')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '复核超额' }))
    await userEvent.fill(screen.getByLabelText('凭证编号'), 'supplier-invoice')
    await userEvent.fill(
      screen.getByLabelText('原因'),
      'Matches the supplier invoice'
    )
    await userEvent.click(screen.getByRole('button', { name: '确认复核' }))
    await expect.element(screen.getByText('超预扣已复核')).toBeVisible()
    expect(adminServer.requestsTo(endpoint).map(({ body }) => body)).toEqual([
      {
        action: 'CONFIRM_OVERRUN',
        supplier_cost_atoms: '40000000',
        evidence_ref: 'supplier-invoice',
        reason: 'Matches the supplier invoice',
      },
    ])
  })
})
