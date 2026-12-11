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
        currency: 'EUR',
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

  it('shows the reviewed supplier cost and identifies the original amount', async () => {
    adminServer.on(`GET /finance/requests/${requestId}`, () => ({
      body: {
        hold: null,
        entries: [],
        charge: {
          id: attemptId,
          currency: 'USD',
          supplier_currency: 'USD',
          model: 'demo',
          operation: 'chat',
          outcome: 'COMPLETE',
          customer_atoms: '900000000000000000',
          funded_atoms: '900000000000000000',
          debt_atoms: '0',
          refunded_atoms: '0',
          net_revenue_atoms: '900000000000000000',
          supplier_cost_atoms: '500000000000000000',
          booked_supplier_cost_atoms: '700000000000000000',
          gross_margin_atoms: '400000000000000000',
          usage: { output_tokens: '3' },
        },
      },
    }))
    const { screen } = await renderApp(`/requests/${requestId}`)
    await expect
      .element(screen.getByText('复核后上游成本', { exact: true }))
      .toBeVisible()
    await expect.element(screen.getByText('原始入账')).toBeVisible()
    await expect.element(screen.getByText(/^0\.50\s*USD$/)).toBeVisible()
    await expect.element(screen.getByText(/^0\.70\s*USD$/)).toBeVisible()
  })

  it('shows the video poll outcome and links the original charge separately', async () => {
    const originalId = '66666666-6666-4666-8666-666666666666'
    adminServer.on(`GET /finance/requests/${requestId}`, () => ({
      body: {
        hold: null,
        charge: null,
        entries: [],
        diagnostics: {
          request: {
            outcome: 'failed',
            status: 429,
            client_http_status: 429,
            terminal_error_code: 'upstream_rate_limited',
            video_task: {
              action: 'poll',
              task_id: 'vid_example',
              submission_request_id: originalId,
              status: 'PROCESSING',
              poll: {
                id: attemptId,
                channel_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
                dispatch: 'sent',
                upstream_status: 503,
                upstream_request_id: 'vendor-poll-1',
                provider_error: { code: 'vendor_limit', source: 'body' },
              },
            },
          },
          attempts: [],
        },
      },
    }))
    const { screen } = await renderApp(`/requests/${requestId}`)
    await expect
      .element(screen.getByText('upstream_rate_limited'))
      .toBeVisible()
    await expect
      .element(screen.getByText('HTTP 503', { exact: true }))
      .toBeVisible()
    await expect
      .element(screen.getByText('vendor_limit', { exact: true }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('link', { name: '原提交请求账务' }))
      .toHaveAttribute('href', `/requests/${originalId}`)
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
          input_reservation: {
            visible_tokens: 429,
            media_estimate_tokens: 256,
            customer_price_ceiling: '5000',
            supplier_price_ceiling: '4000',
          },
          reconciliation_reason: 'usage_missing',
        },
      ],
    })
    const { screen } = await renderApp(`/requests/${requestId}`)
    await expect.element(screen.getByText('出站可见输入估算')).toBeVisible()
    await expect
      .element(screen.getByText('429 Token', { exact: true }))
      .toBeVisible()
    await expect.element(screen.getByText('媒体输入近似值')).toBeVisible()
    await expect.element(screen.getByText('按价卡上限预留')).toBeVisible()
    await expect
      .element(screen.getByText('4000 Token', { exact: true }))
      .toBeVisible()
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

  it('does not show a token reservation when the price has no token ceiling', async () => {
    serveRequest('SETTLED', 'SETTLED', null, undefined, {
      request: { outcome: 'succeeded', status: 200 },
      attempts: [
        {
          attempt_id: attemptId,
          order: 1,
          channel: 'text-fixture',
          upstream_status: 200,
          input_reservation: { visible_tokens: 42, media_estimate_tokens: 0 },
        },
      ],
    })
    const { screen } = await renderApp(`/requests/${requestId}`)
    await screen.getByText('text-fixture · HTTP 200', { exact: true }).click()
    await expect.element(screen.getByText('42 Token')).toBeVisible()
    expect(screen.getByText('按价卡上限预留').query()).toBeNull()
  })

  it.each([
    ['UNKNOWN', 'UNKNOWN'],
    ['UNKNOWN', 'HELD'],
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
    ['SETTLED', 'HELD'],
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

  it.each([
    ['HELD', false],
    ['UNKNOWN', true],
    ['SETTLED', false],
  ])(
    'matches customer reconciliation eligibility for a %s hold',
    async (state, eligible) => {
      serveRequest(state, 'UNKNOWN')
      const { screen } = await renderApp(`/requests/${requestId}`)
      const button = screen.getByRole('button', {
        name: '处理请求',
        exact: true,
      })
      if (eligible) await expect.element(button).toBeEnabled()
      else await expect.element(button).toBeDisabled()
    }
  )

  it('shows the client error for HTTP moderation and retains the policy rule separately', async () => {
    serveRequest('RELEASED', 'RELEASED', null, undefined, {
      request: {
        outcome: 'failed',
        status: 400,
        client_http_status: 400,
        client_transport: 'http',
        error_code: 'fixture_block',
        terminal_error_code: 'content_blocked',
      },
      attempts: [],
    })
    const { screen } = await renderApp(`/requests/${requestId}`)
    await expect
      .element(screen.getByText('content_blocked', { exact: true }))
      .toBeVisible()
    await expect
      .element(screen.getByText('fixture_block', { exact: true }))
      .toBeVisible()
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

it('shows the customer wallet currency on an unsettled hold with a USD supplier', async () => {
  adminServer.reset()
  useAuthStore.getState().setSession(testSession)
  serveRequest('HELD', 'HELD')
  const { screen } = await renderApp('/requests/' + requestId)
  await expect
    .element(screen.getByText('EUR', { exact: true }).first())
    .toBeVisible()
  expect(screen.getByText('EUR', { exact: true }).all()).toHaveLength(2)
})
