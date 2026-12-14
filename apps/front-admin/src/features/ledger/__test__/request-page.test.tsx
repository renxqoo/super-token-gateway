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
  diagnostics?: RequestDiagnostics,
  deliveryReview?: {
    reason: string
    decision?: string
    report?: { reason: string }
  },
  charged = false,
  confirmationDueAt?: string,
  sequence?: number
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
        deliveryConfirmationDueAt: confirmationDueAt,
        ...(sequence !== undefined && {
          meteringSequence: sequence,
          deliveryWrite: { write_result: 'completed' },
        }),
        deliveryReview,
        expiresAt: '2026-05-06T07:08:09.000Z',
        createdAt: '2026-05-06T07:08:09.000Z',
        closedAt: null,
        reconciliationStartedAt: null,
        reconciliationReason: diagnostics ? 'usage_missing' : null,
      },
      charge: charged
        ? {
            id: attemptId,
            currency: 'EUR',
            supplier_currency: 'USD',
            operation: 'chat',
            model: 'demo',
            outcome: 'COMPLETE',
            customer_atoms: '100',
            refunded_atoms: '0',
            funded_atoms: '100',
            debt_atoms: '0',
            supplier_cost_atoms: '20',
            usage: { output_tokens: '1' },
          }
        : null,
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

  it('shows client parameters on a request without a billing hold', async () => {
    adminServer.on(`GET /finance/requests/${requestId}`, () => ({
      body: {
        hold: null,
        charge: null,
        entries: [],
        diagnostics: {
          request: {
            outcome: 'failed',
            status: 503,
            client_http_status: 503,
            client_parameters: {
              'reasoning.effort': 'high',
              max_output_tokens: 512,
            },
          },
          attempts: [],
        },
      },
    }))
    const { screen } = await renderApp(`/requests/${requestId}`)
    const params = screen.getByRole('region', { name: '客户端参数' })
    await expect
      .element(params.getByText('reasoning.effort=high'))
      .toBeVisible()
    await expect
      .element(params.getByText('max_output_tokens=512'))
      .toBeVisible()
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

  it.each([0, 1024])(
    'shows %i tokens of context left and explains the two reserved input quantities',
    async (remaining) => {
      serveRequest('SETTLED', 'SETTLED', null, undefined, {
        request: { outcome: 'succeeded', status: 200 },
        attempts: [
          {
            attempt_id: attemptId,
            order: 1,
            channel: 'long-text',
            upstream_status: 200,
            input_reservation: {
              visible_tokens: 20000,
              media_estimate_tokens: 0,
              provider_input_tokens: 20000,
              tokenizer_input_tokens: 19320,
              context_input_tokens: 20000,
              context_output_tokens: 18,
              context_length: 20018 + remaining,
              wire_text_estimate_tokens: 80250,
              customer_price_ceiling: '100000',
              supplier_price_ceiling: '32768',
            },
            reservation_policy: {
              revision: 1,
              mode: 'REGULAR',
              rule_ids: [],
              rule_names: [],
              clamp_reasons: ['CONTEXT', 'SUPPLIER_RESERVE_LIMIT'],
              customer_quote: {
                currency: 'EUR',
                amount_atoms: '160554',
                rate_card_id: 'long-context-eur',
                matched_cliff_tier_index: 1,
                text_input_source: 'wire',
                worst_case_usage: {
                  input_tokens: '80250',
                  output_tokens: '18',
                },
              },
              supplier_quote: {
                currency: 'USD',
                amount_atoms: '65590',
                text_input_source: 'ceiling',
                worst_case_usage: {
                  input_tokens: '32768',
                  output_tokens: '18',
                },
              },
            },
            billing_usage: {
              status: 'complete',
              source: 'estimated',
              estimated_dimensions: ['output_tokens'],
            },
            settlement_estimate: {
              output_tokens: {
                method: 'plaintext',
                initial: 20,
                limited: 18,
                fitted: '14',
              },
            },
          },
        ],
      })
      const { screen } = await renderApp(`/requests/${requestId}`)
      await screen.getByText('long-text · HTTP 200', { exact: true }).click()
      expect(screen.getByText('降额原因', { exact: true }).all()).toHaveLength(
        1
      )
      for (const text of [
        `输入 20000 + 输出上限 18 = 20018 · 窗口 ${20018 + remaining} · 剩余 ${remaining} Token`,
        '默认输出上限超过剩余上下文窗口',
        '超过路由的供应商预扣上限',
        '出站文本估算 · 输入 Token 80250 · 输出 Token 18',
        'long-context-eur · 全量阶梯第 2 档',
        '价卡上限 · 输入 Token 32768 · 输出 Token 18',
        '本地分词器计数',
        '19320 Token',
        '供应商输入计数',
        '结算估算维度',
        '输出 Token',
        '输出正文估算 20 → 限额后 18 → 预扣内 14 Token',
        /^0\.000000000000160554\s*EUR$/,
        /^0\.00000000000006559\s*USD$/,
      ])
        await expect
          .element(screen.getByText(text, { exact: true }).first())
          .toBeVisible()
    }
  )

  it('distinguishes the certified input bound from the original wire estimate', async () => {
    serveRequest('SETTLED', 'SETTLED', null, undefined, {
      request: { outcome: 'succeeded', status: 200 },
      attempts: [
        {
          attempt_id: attemptId,
          order: 1,
          channel: 'bound',
          upstream_status: 200,
          input_reservation: {
            visible_tokens: 12,
            media_estimate_tokens: 0,
            tokenizer_input_tokens: 12,
            wire_text_estimate_tokens: 276,
            tokenizer_bound: {
              tokens: 15,
              proof_id: 'b'.repeat(64),
              max_extra_tokens: 3,
              plugin_id: 'tok',
              model_revision: 'v1',
              template_sha256: 'a'.repeat(64),
            },
          },
          reservation_policy: {
            revision: 1,
            mode: 'REGULAR',
            rule_ids: [],
            rule_names: [],
            clamp_reasons: [],
            customer_quote: {
              currency: 'USD',
              amount_atoms: '54',
              text_input_source: 'tokenizer',
              worst_case_usage: { input_tokens: '15', output_tokens: '8' },
            },
          },
        },
      ],
    })
    const { screen } = await renderApp(`/requests/${requestId}`)
    await screen.getByText('bound · HTTP 200', { exact: true }).click()
    await expect
      .element(
        screen.getByText('15 Token · 含额外开销上限 3 Token · 模型修订 v1')
      )
      .toBeVisible()
    await expect
      .element(screen.getByText('分词器上界 · 输入 Token 15 · 输出 Token 8'))
      .toBeVisible()
    await expect
      .element(screen.getByText('276 Token · 出站文本估算'))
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

  it('keeps the customer decision disabled while the response awaits delivery confirmation', async () => {
    serveRequest(
      'UNKNOWN',
      'UNKNOWN',
      null,
      undefined,
      undefined,
      undefined,
      false,
      '2026-12-14T12:10:00Z'
    )
    const { screen } = await renderApp(`/requests/${requestId}`)
    await expect
      .element(screen.getByRole('button', { name: '处理请求', exact: true }))
      .toBeDisabled()
    await expect.element(screen.getByText('写出确认截止')).toBeVisible()
  })

  it.each(['NO_OUTPUT', 'UNCONFIRMED'])(
    'shows the delivery result once during %s review',
    async (reason) => {
      serveRequest(
        'UNKNOWN',
        'UNKNOWN',
        null,
        undefined,
        undefined,
        { reason },
        false,
        undefined,
        9
      )
      const { screen } = await renderApp(`/requests/${requestId}`)
      await expect
        .element(screen.getByText('网关写出', { exact: true }))
        .toBeVisible()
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

  it('can report client delivery evidence after a successful charge without issuing a refund', async () => {
    const endpoint = `POST /finance/requests/${requestId}/resolve`
    const reason = '客户工单 42 显示超时且没有收到响应头'
    const serve = (reported: boolean) =>
      serveRequest(
        'SETTLED',
        'SETTLED',
        null,
        undefined,
        undefined,
        reported ? { reason: 'UNCONFIRMED', report: { reason } } : undefined,
        true
      )
    serve(false)
    adminServer.on(endpoint, () => {
      serve(true)
      return { body: { state: 'SETTLED', replayed: false } }
    })
    const { screen } = await renderApp(`/requests/${requestId}`)
    const open = screen.getByRole('button', { name: '发起交付复核' })
    await userEvent.click(open)
    await userEvent.fill(screen.getByLabelText('客户侧证据'), reason)
    await userEvent.click(screen.getByRole('button', { name: '提交复核' }))
    await expect
      .element(screen.getByText(reason, { exact: true }))
      .toBeVisible()
    await expect.element(open).not.toBeInTheDocument()
    await expect
      .element(screen.getByRole('button', { name: '处理请求', exact: true }))
      .toBeEnabled()
    expect(adminServer.requestsTo(endpoint).map((r) => r.body)).toEqual([
      { action: 'OPEN_REVIEW', reason },
    ])
  })

  it.each([
    ['确认保留原扣款', 'CONFIRM_CHARGE'],
    ['退还剩余可退金额', 'REFUND_REMAINDER'],
  ] as const)(
    'can %s only once for a charged request awaiting delivery review',
    async (label, decision) => {
      const serve = (completed: boolean) =>
        serveRequest('SETTLED', 'SETTLED', null, undefined, undefined, {
          reason: 'UNCONFIRMED',
          ...(completed && { decision }),
        })
      serve(false)
      const endpoint = `POST /finance/requests/${requestId}/resolve`
      adminServer.on(endpoint, () => {
        serve(true)
        return { body: { state: 'SETTLED', replayed: false } }
      })
      const { screen } = await renderApp(`/requests/${requestId}`)
      const button = screen.getByRole('button', {
        name: '处理请求',
        exact: true,
      })
      await expect.element(button).toBeEnabled()
      await userEvent.click(button)
      await userEvent.click(screen.getByRole('combobox', { name: '处理方式' }))
      await userEvent.click(screen.getByRole('option', { name: label }))
      await userEvent.fill(screen.getByLabelText('原因'), '已核对本次交付记录')
      await userEvent.click(screen.getByRole('button', { name: '确认处理' }))
      await expect.element(button).toBeDisabled()
      expect(adminServer.requestsTo(endpoint).map((r) => r.body)).toEqual([
        { action: decision, reason: '已核对本次交付记录' },
      ])
    }
  )

  it.each([undefined, 9])(
    'shows and confirms a supplier overrun on an already settled request at sequence %s',
    async (sequence) => {
      const overrun = {
        supplier_cost_atoms: '40000000',
        excess_atoms: '30000000',
      }
      serveRequest(
        'SETTLED',
        'SETTLED',
        null,
        { ...overrun, state: 'PENDING' },
        undefined,
        undefined,
        false,
        undefined,
        sequence
      )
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
      await userEvent.fill(
        screen.getByLabelText('凭证编号'),
        'supplier-invoice'
      )
      await userEvent.fill(
        screen.getByLabelText('原因'),
        'Matches the supplier invoice'
      )
      await userEvent.click(screen.getByRole('button', { name: '确认复核' }))
      await expect.element(screen.getByText('超预扣已复核')).toBeVisible()
      expect(adminServer.requestsTo(endpoint).map(({ body }) => body)).toEqual([
        {
          ...(sequence !== undefined && {
            operation_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
            expected_sequence: 9,
          }),
          action: 'CONFIRM_OVERRUN',
          supplier_cost_atoms: '40000000',
          evidence_ref: 'supplier-invoice',
          reason: 'Matches the supplier invoice',
        },
      ])
    }
  )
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
