import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { resetCurrencyRegistry } from '@gateway/console-ui/lib/money'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { type PriceVersionView } from '@/api/pricing'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

const MODEL_ID = '77777777-7777-4777-8777-777777777777'
const ACTIVE_ID = '11111111-1111-4111-8111-111111111111'
const SCHEDULED_ID = '22222222-2222-4222-8222-222222222222'
const SUPERSEDED_ID = '33333333-3333-4333-8333-333333333333'
const RETIRED_ID = '44444444-4444-4444-8444-444444444444'
const CANCELLED_ID = '55555555-5555-4555-8555-555555555555'

const CURRENCIES = [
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
  {
    code: 'CNY',
    name: 'Chinese Yuan',
    symbol: '¥',
    decimals: 9,
    minor_digits: 2,
    kind: 'FIAT',
    settlement_enabled: true,
    fiat_payment_enabled: true,
    created_at: '2026-12-01T00:00:00.000Z',
  },
]

const MODELS = [
  {
    id: MODEL_ID,
    public_id: 'v15-chat',
    display_name: 'V15 Chat',
    provider_family: 'openai',
    capabilities: ['chat'],
    context_window: 128000,
    max_output_tokens: 16384,
    enabled: true,
    created_at: '2026-12-01T00:00:00.000Z',
  },
]

const ACTIVE_VERSION: PriceVersionView = {
  id: ACTIVE_ID,
  model_id: MODEL_ID,
  operation: '*',
  side: 'CUSTOMER',
  currency: 'USD',
  basis: 'PROVIDER_USAGE',
  rates: {
    input_tokens: { numerator: '1500', denominator: '1' },
    output_tokens: { numerator: '6000', denominator: '1' },
  },
  ceilings: {},
  pricing_spec: {},
  version: 2,
  effective_from: '2026-12-20T00:00:00.000Z',
  effective_to: null,
  cancelled_at: null,
  lifecycle_status: 'ACTIVE',
  source: 'MANUAL',
  source_digest: 'a'.repeat(64),
  created_at: '2026-12-20T00:00:00.000Z',
}

const SCHEDULED_VERSION: PriceVersionView = {
  id: SCHEDULED_ID,
  model_id: MODEL_ID,
  operation: '*',
  side: 'CUSTOMER',
  currency: 'USD',
  basis: 'PROVIDER_USAGE',
  rates: {
    input_tokens: { numerator: '2500', denominator: '1' },
    output_tokens: { numerator: '8000', denominator: '1' },
  },
  ceilings: {},
  pricing_spec: {},
  version: 3,
  effective_from: '2027-01-15T00:00:00.000Z',
  effective_to: null,
  cancelled_at: null,
  lifecycle_status: 'SCHEDULED',
  source: 'MANUAL',
  source_digest: 'b'.repeat(64),
  created_at: '2026-12-24T00:00:00.000Z',
}

const HISTORY_VERSIONS: PriceVersionView[] = [
  ACTIVE_VERSION,
  SCHEDULED_VERSION,
  {
    ...ACTIVE_VERSION,
    id: SUPERSEDED_ID,
    version: 1,
    effective_from: '2026-11-01T00:00:00.000Z',
    lifecycle_status: 'SUPERSEDED',
    source_digest: 'c'.repeat(64),
  },
  {
    ...ACTIVE_VERSION,
    id: RETIRED_ID,
    currency: 'CNY',
    version: 1,
    effective_from: '2026-11-01T00:00:00.000Z',
    effective_to: '2026-12-23T08:00:00.000Z',
    lifecycle_status: 'RETIRED',
    source_digest: 'd'.repeat(64),
  },
  {
    ...SCHEDULED_VERSION,
    id: CANCELLED_ID,
    version: 4,
    effective_from: '2027-02-01T00:00:00.000Z',
    cancelled_at: '2026-12-24T09:00:00.000Z',
    lifecycle_status: 'CANCELLED',
    source_digest: 'e'.repeat(64),
  },
]

describe('V15-10b: Price Version Immutable Soft Lifecycle & Adjustment UX', () => {
  beforeEach(() => {
    toast.dismiss()
    adminServer.reset()
    resetCurrencyRegistry()
    useAuthStore.getState().setSession(testSession)
    adminServer.on('GET /currencies', () => ({ body: { items: CURRENCIES } }))
    adminServer.on('GET /models', () => ({ body: { items: MODELS } }))
    adminServer.on('GET /pricing/versions', ({ params }) => {
      if (params.latest_only === true || params.latest_only === 'true') {
        return { body: { items: [ACTIVE_VERSION, SCHEDULED_VERSION] } }
      }
      return { body: { items: HISTORY_VERSIONS } }
    })
  })

  it('defaults to 生效与预约 view, renders 调价/修改预约/撤销预约, locks scope on 调价, and unlocks scope on 另存为其他币种/操作', async () => {
    adminServer.on('POST /pricing/versions', ({ body }) => ({
      status: 201,
      body: {
        price_version: {
          ...ACTIVE_VERSION,
          id: '66666666-6666-4666-8666-666666666666',
          version: 4,
          ...(body as Record<string, unknown>),
          lifecycle_status: 'ACTIVE',
        },
      },
    }))

    const { screen } = await renderApp('/pricing')

    await expect
      .element(screen.getByRole('button', { name: '调价', exact: true }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: '修改预约' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: '撤销预约' }))
      .toBeVisible()
    expect(screen.getByRole('button', { name: '复制新建' }).query()).toBeNull()

    const listReqs = adminServer.requestsTo('GET /pricing/versions')
    expect(listReqs[0]?.params).toMatchObject({
      latest_only: true,
      include_scheduled: true,
    })

    await userEvent.click(
      screen.getByRole('button', { name: '调价', exact: true })
    )
    await expect
      .element(screen.getByText(/价目版本不可原地篡改以保障历史账单可追溯/))
      .toBeVisible()
    await expect
      .element(screen.getByRole('combobox', { name: '目标模型' }))
      .toBeDisabled()
    await expect
      .element(screen.getByRole('combobox', { name: '适用操作' }))
      .toBeDisabled()
    await expect
      .element(screen.getByRole('combobox', { name: '定价侧别' }))
      .toBeDisabled()
    await expect
      .element(screen.getByRole('combobox', { name: '计价币种' }))
      .toBeDisabled()

    await userEvent.clear(screen.getByLabelText('输入单价（$ / 1M）'))
    await userEvent.fill(screen.getByLabelText('输入单价（$ / 1M）'), '1.8')
    await userEvent.click(screen.getByRole('button', { name: '发布新版本' }))

    const createReqs = adminServer.requestsTo('POST /pricing/versions')
    expect(createReqs).toHaveLength(1)
    expect(createReqs[0]?.body).toMatchObject({
      model_id: MODEL_ID,
      operation: '*',
      side: 'CUSTOMER',
      currency: 'USD',
    })

    await userEvent.click(
      screen.getByRole('button', { name: '更多操作 v15-chat v2' })
    )
    await userEvent.click(
      screen.getByRole('menuitem', { name: '另存为其他币种/操作' })
    )
    await expect
      .element(screen.getByRole('combobox', { name: '目标模型' }))
      .not.toBeDisabled()
    await expect
      .element(screen.getByRole('combobox', { name: '适用操作' }))
      .not.toBeDisabled()
    await expect
      .element(screen.getByRole('combobox', { name: '定价侧别' }))
      .not.toBeDisabled()
    await expect
      .element(screen.getByRole('combobox', { name: '计价币种' }))
      .not.toBeDisabled()
  })

  it('revises and cancels SCHEDULED price versions through /revise and /cancel endpoints', async () => {
    adminServer.on(`POST /pricing/versions/${SCHEDULED_ID}/revise`, () => ({
      status: 201,
      body: {
        cancelled_version: {
          ...SCHEDULED_VERSION,
          cancelled_at: '2026-12-24T10:00:00.000Z',
          lifecycle_status: 'CANCELLED',
        },
        price_version: {
          ...SCHEDULED_VERSION,
          id: '77777777-8888-4888-8888-888888888888',
          version: 4,
          lifecycle_status: 'SCHEDULED',
        },
      },
    }))
    adminServer.on(`POST /pricing/versions/${SCHEDULED_ID}/cancel`, () => ({
      status: 200,
      body: {
        price_version: {
          ...SCHEDULED_VERSION,
          cancelled_at: '2026-12-24T10:05:00.000Z',
          lifecycle_status: 'CANCELLED',
        },
      },
    }))

    const { screen } = await renderApp('/pricing')

    await userEvent.click(screen.getByRole('button', { name: '修改预约' }))
    await expect.element(screen.getByText(/保存将原子撤销原预约/)).toBeVisible()
    await expect
      .element(screen.getByRole('combobox', { name: '计价币种' }))
      .toBeDisabled()
    await userEvent.clear(screen.getByLabelText('输入单价（$ / 1M）'))
    await userEvent.fill(screen.getByLabelText('输入单价（$ / 1M）'), '2')
    await userEvent.click(screen.getByRole('button', { name: '保存预约修订' }))

    const reviseReqs = adminServer.requestsTo(
      `POST /pricing/versions/${SCHEDULED_ID}/revise`
    )
    expect(reviseReqs).toHaveLength(1)
    expect(reviseReqs[0]?.body).toMatchObject({
      model_id: MODEL_ID,
      currency: 'USD',
      effective_from: SCHEDULED_VERSION.effective_from,
    })

    await userEvent.click(screen.getByRole('button', { name: '撤销预约' }))
    await userEvent.fill(
      screen.getByLabelText('撤销原因（可选）'),
      '取消涨价计划'
    )
    await userEvent.click(screen.getByRole('button', { name: '确认撤销预约' }))

    const cancelReqs = adminServer.requestsTo(
      `POST /pricing/versions/${SCHEDULED_ID}/cancel`
    )
    expect(cancelReqs).toHaveLength(1)
    expect(cancelReqs[0]?.body).toEqual({ reason: '取消涨价计划' })
  })

  it('retires ACTIVE price version (immediate and scheduled), surfaces 409 Chinese guard errors, and renders 全部历史 states', async () => {
    let retireAttempt = 0
    adminServer.on(`POST /pricing/versions/${ACTIVE_ID}/retire`, ({ body }) => {
      retireAttempt += 1
      if (retireAttempt === 1) {
        return {
          status: 409,
          body: {
            error: {
              code: 'supplier_price_required_by_cost_plus',
              message: 'Supplier price required',
              details: {
                dependent_customer_version_ids: ['cust-1'],
              },
            },
          },
        }
      }
      if (retireAttempt === 2) {
        return {
          status: 409,
          body: {
            error: {
              code: 'price_version_referenced_by_active_rule',
              message: 'Referenced by active rule',
              details: {
                modifier_ids: ['mod-1'],
                override_ids: [],
              },
            },
          },
        }
      }
      const payload = body as { effective_to?: string }
      return {
        status: 200,
        body: {
          price_version: {
            ...ACTIVE_VERSION,
            effective_to: payload.effective_to ?? '2026-12-24T12:00:00.000Z',
            lifecycle_status: payload.effective_to ? 'ACTIVE' : 'RETIRED',
          },
        },
      }
    })

    const { screen } = await renderApp('/pricing')

    await userEvent.click(
      screen.getByRole('button', { name: '更多操作 v15-chat v2' })
    )
    await userEvent.click(screen.getByRole('menuitem', { name: '停用价卡' }))
    await userEvent.fill(
      screen.getByLabelText('停用原因（可选）'),
      '暂停 USD 报价'
    )
    await userEvent.click(screen.getByRole('button', { name: '确认立即停用' }))

    await expect
      .element(screen.getByText(/成本加成（cost_plus）客户公式价卡依赖/))
      .toBeVisible()
    await expect
      .element(screen.getByText(/关联 1 条客户公式价卡/))
      .toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '确认立即停用' }))
    await expect
      .element(screen.getByText(/正被启用中的调价规则或客户专属覆盖引用/))
      .toBeVisible()
    await expect.element(screen.getByText(/1 条调价规则/)).toBeVisible()

    await userEvent.click(screen.getByRole('radio', { name: '预约停用时间' }))
    await userEvent.fill(
      screen.getByLabelText('停用生效时间'),
      '2027-01-20T12:00'
    )
    await userEvent.click(screen.getByRole('button', { name: '确认预约停用' }))

    const retireReqs = adminServer.requestsTo(
      `POST /pricing/versions/${ACTIVE_ID}/retire`
    )
    expect(retireReqs).toHaveLength(3)
    expect(retireReqs[2]?.body).toMatchObject({
      reason: '暂停 USD 报价',
      effective_to: expect.stringMatching(/^2027-01-20T/),
    })

    await userEvent.click(screen.getByRole('button', { name: '全部历史' }))
    await expect.element(screen.getByText('已替代')).toBeVisible()
    await expect.element(screen.getByText('已停用')).toBeVisible()
    await expect.element(screen.getByText('已撤销')).toBeVisible()
    await expect.element(screen.getByText(/停用于/)).toBeVisible()
    await expect.element(screen.getByText(/撤销于/)).toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: '重新定价' }))
      .toBeVisible()
  })
})
