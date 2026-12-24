import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'
import { resetCurrencyRegistry } from '@/lib/money'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

const MODEL_ID = '77777777-7777-4777-8777-777777777777'
const ORG_ID = '99999999-9999-4999-8999-999999999999'

const CURRENCIES = [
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
    code: 'POINTS',
    name: 'Service Points',
    symbol: 'pts',
    decimals: 6,
    minor_digits: 2,
    kind: 'VIRTUAL',
    settlement_enabled: true,
    fiat_payment_enabled: false,
    created_at: '2026-12-01T00:00:00.000Z',
  },
]

const MODELS = [
  {
    id: MODEL_ID,
    public_id: 'deepseek-chat',
    display_name: 'DeepSeek Chat',
    provider_family: 'deepseek',
    capabilities: ['text'],
    context_window: 128000,
    max_output_tokens: 8192,
    enabled: true,
    created_at: '2026-12-01T00:00:00.000Z',
  },
]

describe('Multimodal Pricing Center, Negative Margin Confirmation, Modifiers & Simulator', () => {
  beforeEach(() => {
    toast.dismiss()
    adminServer.reset()
    resetCurrencyRegistry()
    useAuthStore.getState().setSession(testSession)
    adminServer.on('GET /currencies', () => ({ body: { items: CURRENCIES } }))
    adminServer.on('GET /models', () => ({ body: { items: MODELS } }))
    adminServer.on('GET /orgs', () => ({
      body: {
        items: [
          {
            id: ORG_ID,
            name: 'Enterprise CN',
            slug: 'enterprise-cn',
            kind: 'TEAM',
            settlement_currency: 'CNY',
            referral_code: 'ENTCN',
            referred_by_org_id: null,
            min_balance_atoms: '0',
            max_concurrency: 100,
            disabled: false,
            created_at: '2026-12-01T00:00:00.000Z',
            cash_atoms: '500000000000',
            balance_version: '1',
            frozen_debt: false,
          },
        ],
      },
    }))
    adminServer.on('GET /channels', () => ({ body: { items: [] } }))
    adminServer.on('GET /pricing/versions', () => ({ body: { items: [] } }))
    adminServer.on('GET /pricing/modifiers', () => ({ body: { items: [] } }))
    adminServer.on('GET /pricing/overrides', () => ({ body: { items: [] } }))
  })

  it('handles 422 negative_margin_detected warning and re-submits with allow_negative_margin: true', async () => {
    let attempts = 0
    adminServer.on('POST /pricing/versions', ({ body }) => {
      attempts += 1
      const payload = body as { allow_negative_margin?: boolean }
      if (!payload.allow_negative_margin) {
        return {
          status: 422,
          body: {
            error: {
              code: 'negative_margin_detected',
              message: 'Customer rate card produces negative margin',
              details: {
                customer_currency: 'CNY',
                supplier_currency: 'USD',
                customer_atoms: '1000000000',
                supplier_atoms: '200000000',
                normalized_supplier_atoms: '1450000000',
                supplier_usd_atoms: '200000000',
                gross_margin_atoms: '-450000000',
                margin_bps: '-4500',
                is_negative_margin: true,
              },
            },
          },
        }
      }
      return {
        status: 201,
        body: {
          price_version: {
            id: '88888888-8888-4888-8888-888888888888',
            model_id: MODEL_ID,
            operation: 'chat',
            side: 'CUSTOMER',
            currency: 'CNY',
            basis: 'PROVIDER_USAGE',
            rates: {
              input_tokens: { numerator: '500', denominator: '1' },
              output_tokens: { numerator: '1000', denominator: '1' },
            },
            ceilings: {},
            pricing_spec: {},
            version: 1,
            effective_from: '2026-12-22T00:00:00.000Z',
            source: 'MANUAL',
            source_digest: 'c'.repeat(64),
            created_at: '2026-12-22T00:00:00.000Z',
          },
        },
      }
    })

    const { screen } = await renderApp('/pricing')

    await userEvent.click(screen.getByRole('button', { name: '新建价目版本' }))
    await userEvent.fill(screen.getByLabelText('输入单价（¥ / 1M）'), '0.5')
    await userEvent.fill(screen.getByLabelText('输出单价（¥ / 1M）'), '1')
    await userEvent.click(screen.getByRole('button', { name: '发布价目版本' }))

    await expect
      .element(
        screen.getByText('检测到负毛利定价（422 negative_margin_detected）')
      )
      .toBeVisible()
    await expect.element(screen.getByText('¥1.00')).toBeVisible()
    await expect.element(screen.getByText('-¥0.45')).toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: '确认负毛利并强制发布' }))
      .toBeDisabled()

    await userEvent.click(
      screen.getByLabelText(
        '我已知晓该定价低于上游成本（负毛利），仍需强制发布'
      )
    )
    await userEvent.click(
      screen.getByRole('button', { name: '确认负毛利并强制发布' })
    )

    expect(attempts).toBe(2)
    const reqs = adminServer.requestsTo('POST /pricing/versions')
    expect(reqs).toHaveLength(2)
    expect(reqs[0]?.body).not.toHaveProperty('allow_negative_margin')
    expect(reqs[1]?.body).toMatchObject({
      model_id: MODEL_ID,
      operation: '*',
      side: 'CUSTOMER',
      currency: 'CNY',
      allow_negative_margin: true,
    })
  })

  it('creates cross-midnight peak/off-peak modifier using the 夜间八折 preset', async () => {
    adminServer.on('POST /pricing/modifiers', ({ body }) => ({
      status: 201,
      body: {
        modifier: {
          id: '66666666-6666-4666-8666-666666666666',
          ...(body as Record<string, unknown>),
          created_at: '2026-12-22T00:00:00.000Z',
          updated_at: '2026-12-22T00:00:00.000Z',
        },
      },
    }))

    const { screen } = await renderApp('/pricing?tab=modifiers')

    await userEvent.click(screen.getByRole('button', { name: '新建调价规则' }))
    await userEvent.click(
      screen.getByRole('button', { name: '夜间八折（22:00–06:00）' })
    )
    await expect
      .element(
        screen.getByText('Asia/Shanghai · 每日 22:00–24:00', { exact: true })
      )
      .toBeVisible()
    await expect
      .element(
        screen.getByText('Asia/Shanghai · 每日 00:00–06:00', { exact: true })
      )
      .toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '保存调价规则' }))

    const reqs = adminServer.requestsTo('POST /pricing/modifiers')
    expect(reqs).toHaveLength(1)
    expect(reqs[0]?.body).toMatchObject({
      name: '夜间八折（22:00–06:00）',
      layer: 'PRODUCT',
      kind: 'MULTIPLIER',
      stacking: 'MULTIPLY',
      multiplier_numerator: '4',
      multiplier_denominator: '5',
      time_windows: [
        {
          timezone: 'Asia/Shanghai',
          start_minute: 1320,
          end_minute: 1440,
        },
        {
          timezone: 'Asia/Shanghai',
          start_minute: 0,
          end_minute: 360,
        },
      ],
    })
  })

  it('runs interactive pricing simulator and displays off-peak modifier match, margin, negative alert, and breakdown', async () => {
    adminServer.on('POST /pricing/simulate', () => ({
      body: {
        rated_at: '2026-12-22T02:00:00+08:00',
        customer: {
          currency: 'CNY',
          base_currency: 'CNY',
          rate_card_id: '88888888-8888-4888-8888-888888888888',
          matched_matrix_index: null,
          matched_cliff_tier_index: null,
          fx_version_id: null,
          fx_rate: null,
          atom_fx_rate: null,
          combined_multiplier: { numerator: '1', denominator: '2' },
          applied_modifiers: [
            {
              id: '66666666-6666-4666-8666-666666666666',
              name: 'DeepSeek 闲时五折',
              layer: 'PRODUCT',
              kind: 'MULTIPLIER',
              stacking: 'MULTIPLY',
              multiplier: { numerator: '1', denominator: '2' },
            },
          ],
          components: [
            {
              dimension: 'input_tokens',
              curve: 'FLAT',
              raw_quantity: '100000',
              quantized_quantity: '100000',
              numerator: '100000000',
              denominator: '1',
            },
            {
              dimension: 'output_tokens',
              curve: 'FLAT',
              raw_quantity: '25000',
              quantized_quantity: '25000',
              numerator: '100000000',
              denominator: '1',
            },
          ],
          raw_atoms: '200000000',
          clamped_by: null,
          total_atoms: '200000000',
          reservation_atoms: '250000000',
        },
        supplier: {
          currency: 'USD',
          base_currency: 'USD',
          rate_card_id: '55555555-5555-4555-8555-555555555555',
          matched_matrix_index: null,
          matched_cliff_tier_index: null,
          fx_version_id: null,
          fx_rate: null,
          atom_fx_rate: null,
          combined_multiplier: { numerator: '1', denominator: '1' },
          applied_modifiers: [],
          components: [],
          raw_atoms: '40000000',
          clamped_by: null,
          total_atoms: '40000000',
        },
        margin: {
          comparable: true,
          customer_currency: 'CNY',
          supplier_currency: 'USD',
          customer_atoms: '200000000',
          supplier_atoms: '40000000',
          normalized_supplier_atoms: '290000000',
          supplier_usd_atoms: '40000000',
          gross_margin_atoms: '-90000000',
          margin_bps: '-4500',
          is_negative_margin: true,
          allowed: false,
          reason: 'negative_margin',
        },
      },
    }))

    const { screen } = await renderApp('/pricing?tab=simulator')

    await expect.element(screen.getByText('输入 Token')).toBeVisible()
    await expect.element(screen.getByText('输出 Token')).toBeVisible()
    await userEvent.click(
      screen.getByRole('button', { name: '夜间闲时 02:00' })
    )
    await userEvent.click(screen.getByRole('button', { name: '开始试算' }))

    await expect.element(screen.getByText('负毛利警告')).toBeVisible()
    await expect.element(screen.getByText('DeepSeek 闲时五折')).toBeVisible()
    await expect.element(screen.getByText('¥0.20').first()).toBeVisible()
    await expect.element(screen.getByText('客户应收合计（CNY）')).toBeVisible()
    await expect
      .element(screen.getByText('$0.04', { exact: true }))
      .toBeVisible()
    await expect.element(screen.getByText('-¥0.09')).toBeVisible()
    await expect.element(screen.getByText('0.5x').first()).toBeVisible()
    await expect
      .element(screen.getByRole('cell', { name: /输入 Token/ }))
      .toBeVisible()

    const simReqs = adminServer.requestsTo('POST /pricing/simulate')
    expect(simReqs).toHaveLength(1)
    expect(simReqs[0]?.body).toMatchObject({
      model: 'deepseek-chat',
      operation: 'chat',
      currency: 'CNY',
      execution_mode: 'SYNC',
    })
    const sentRatedAt = (simReqs[0]?.body as { rated_at: string }).rated_at
    const parsedRatedAt = new Date(sentRatedAt)
    expect(Number.isNaN(parsedRatedAt.getTime())).toBe(false)
    expect(parsedRatedAt.getHours()).toBe(2)
    expect(parsedRatedAt.getMinutes()).toBe(0)
  })

  it('symptom: P2-4 renders break-even 保本 (0.00%) badge instead of green 正毛利安全 when gross margin is zero', async () => {
    adminServer.on('POST /pricing/simulate', () => ({
      body: {
        rated_at: '2026-12-24T06:00:00.000Z',
        customer: {
          currency: 'USD',
          base_currency: 'USD',
          rate_card_id: '88888888-8888-4888-8888-888888888888',
          matched_matrix_index: null,
          matched_cliff_tier_index: null,
          fx_version_id: null,
          fx_rate: null,
          atom_fx_rate: null,
          combined_multiplier: { numerator: '1', denominator: '1' },
          applied_modifiers: [],
          components: [],
          raw_atoms: '100000000',
          clamped_by: null,
          total_atoms: '100000000',
          reservation_atoms: '100000000',
        },
        supplier: {
          currency: 'USD',
          base_currency: 'USD',
          rate_card_id: '55555555-5555-4555-8555-555555555555',
          matched_matrix_index: null,
          matched_cliff_tier_index: null,
          fx_version_id: null,
          fx_rate: null,
          atom_fx_rate: null,
          combined_multiplier: { numerator: '1', denominator: '1' },
          applied_modifiers: [],
          components: [],
          raw_atoms: '100000000',
          clamped_by: null,
          total_atoms: '100000000',
        },
        margin: {
          comparable: true,
          customer_currency: 'USD',
          supplier_currency: 'USD',
          customer_atoms: '100000000',
          supplier_atoms: '100000000',
          normalized_supplier_atoms: '100000000',
          supplier_usd_atoms: '100000000',
          gross_margin_atoms: '0',
          margin_bps: '0',
          is_negative_margin: false,
          allowed: true,
        },
      },
    }))

    const { screen } = await renderApp('/pricing?tab=simulator')
    await userEvent.click(screen.getByRole('button', { name: '开始试算' }))

    await expect.element(screen.getByText('保本 (0.00%)')).toBeVisible()
    await expect.element(screen.getByText('毛利率 0.00%')).toBeVisible()
    expect(screen.getByText('正毛利安全').query()).toBeNull()
    expect(screen.getByText('负毛利警告').query()).toBeNull()
  })

  it('symptom: P3-11 displays supplier FX conversion rate, converted upstream cost, and half-up 79.29% margin on native CNY card', async () => {
    adminServer.on('POST /pricing/simulate', () => ({
      body: {
        rated_at: '2026-12-24T06:00:00.000Z',
        customer: {
          currency: 'CNY',
          base_currency: 'CNY',
          rate_card_id: '88888888-8888-4888-8888-888888888888',
          matched_matrix_index: null,
          matched_cliff_tier_index: null,
          fx_version_id: null,
          fx_rate: null,
          atom_fx_rate: null,
          combined_multiplier: { numerator: '1', denominator: '1' },
          applied_modifiers: [],
          components: [],
          raw_atoms: '10000000000',
          clamped_by: null,
          total_atoms: '10000000000',
          reservation_atoms: '10000000000',
        },
        supplier: {
          currency: 'USD',
          base_currency: 'USD',
          rate_card_id: '55555555-5555-4555-8555-555555555555',
          matched_matrix_index: null,
          matched_cliff_tier_index: null,
          fx_version_id: null,
          fx_rate: null,
          atom_fx_rate: null,
          combined_multiplier: { numerator: '1', denominator: '1' },
          applied_modifiers: [],
          components: [],
          raw_atoms: '286000000',
          clamped_by: null,
          total_atoms: '286000000',
        },
        margin: {
          comparable: true,
          customer_currency: 'CNY',
          supplier_currency: 'USD',
          customer_atoms: '10000000000',
          supplier_atoms: '286000000',
          normalized_supplier_atoms: '2071000000',
          supplier_cost_in_customer_currency_atoms: '2071000000',
          supplier_fx_applied: true,
          supplier_fx_rate: { numerator: '724125', denominator: '100000' },
          supplier_usd_atoms: '286000000',
          gross_margin_atoms: '7929000000',
          margin_bps: '7929',
          is_negative_margin: false,
          allowed: true,
          reason: null,
        },
      },
    }))

    const { screen } = await renderApp('/pricing?tab=simulator')
    await userEvent.click(screen.getByRole('button', { name: '开始试算' }))

    await expect
      .element(screen.getByText('上游成本折算：7.24125（USD → CNY）'))
      .toBeVisible()
    await expect.element(screen.getByText('≈ ¥2.071')).toBeVisible()
    await expect.element(screen.getByText('毛利率 79.29%')).toBeVisible()
    expect(screen.getByText(/同币种直算/).query()).toBeNull()
  })

  it('shows disabled create toast when creating a modifier with enabled set to false', async () => {
    adminServer.on('POST /pricing/modifiers', ({ body }) => ({
      status: 201,
      body: {
        modifier: {
          id: '66666666-6666-4666-8666-666666666667',
          ...(body as Record<string, unknown>),
          created_at: '2026-12-22T00:00:00.000Z',
          updated_at: '2026-12-22T00:00:00.000Z',
        },
      },
    }))

    const { screen } = await renderApp('/pricing?tab=modifiers')

    await userEvent.click(screen.getByRole('button', { name: '新建调价规则' }))
    await userEvent.fill(screen.getByLabelText('规则名称'), '预置停用折扣')
    await userEvent.click(screen.getByRole('switch', { name: '立即启用' }))
    await userEvent.click(screen.getByRole('button', { name: '保存调价规则' }))

    const reqs = adminServer.requestsTo('POST /pricing/modifiers')
    expect(reqs).toHaveLength(1)
    expect(reqs[0]?.body).toMatchObject({
      name: '预置停用折扣',
      enabled: false,
    })
    await expect
      .element(screen.getByText('调价规则已创建（未启用）'))
      .toBeVisible()
    expect(screen.getByText('调价规则已创建并生效').query()).toBeNull()
  })

  it('filters EXACT_RATE_CARD options by matchModel and matchOperation and clears stale selection', async () => {
    const modelBId = '77777777-7777-4777-8777-777777777778'
    adminServer.on('GET /models', () => ({
      body: {
        items: [
          ...MODELS,
          {
            id: modelBId,
            public_id: 'gpt-4o',
            display_name: 'GPT-4o',
            provider_family: 'openai',
            capabilities: ['text'],
            context_window: 128000,
            max_output_tokens: 16384,
            enabled: true,
            created_at: '2026-12-01T00:00:00.000Z',
          },
        ],
      },
    }))
    adminServer.on('GET /pricing/versions', () => ({
      body: {
        items: [
          {
            id: '11111111-1111-4111-8111-111111111101',
            model_id: MODEL_ID,
            operation: '*',
            side: 'CUSTOMER',
            currency: 'CNY',
            basis: 'PROVIDER_USAGE',
            rates: { input_tokens: { numerator: '1000', denominator: '1' } },
            ceilings: {},
            pricing_spec: {},
            version: 2,
            effective_from: '2026-12-01T00:00:00.000Z',
            source: 'MANUAL',
            source_digest: 'a'.repeat(64),
            created_at: '2026-12-01T00:00:00.000Z',
          },
          {
            id: '11111111-1111-4111-8111-111111111102',
            model_id: modelBId,
            operation: '*',
            side: 'CUSTOMER',
            currency: 'CNY',
            basis: 'PROVIDER_USAGE',
            rates: { input_tokens: { numerator: '2000', denominator: '1' } },
            ceilings: {},
            pricing_spec: {},
            version: 3,
            effective_from: '2026-12-01T00:00:00.000Z',
            source: 'MANUAL',
            source_digest: 'b'.repeat(64),
            created_at: '2026-12-01T00:00:00.000Z',
          },
          {
            id: '11111111-1111-4111-8111-111111111103',
            model_id: null,
            operation: '*',
            side: 'CUSTOMER',
            currency: 'CNY',
            basis: 'PROVIDER_USAGE',
            rates: { input_tokens: { numerator: '500', denominator: '1' } },
            ceilings: {},
            pricing_spec: {},
            version: 1,
            effective_from: '2026-12-01T00:00:00.000Z',
            source: 'MANUAL',
            source_digest: 'c'.repeat(64),
            created_at: '2026-12-01T00:00:00.000Z',
          },
          {
            id: '11111111-1111-4111-8111-111111111104',
            model_id: MODEL_ID,
            operation: 'images',
            side: 'CUSTOMER',
            currency: 'CNY',
            basis: 'PROVIDER_USAGE',
            rates: { images: { numerator: '100000000', denominator: '1' } },
            ceilings: {},
            pricing_spec: {},
            version: 4,
            effective_from: '2026-12-01T00:00:00.000Z',
            source: 'MANUAL',
            source_digest: 'd'.repeat(64),
            created_at: '2026-12-01T00:00:00.000Z',
          },
        ],
      },
    }))

    const { screen } = await renderApp('/pricing?tab=modifiers')

    await userEvent.click(screen.getByRole('button', { name: '新建调价规则' }))
    await userEvent.fill(screen.getByLabelText('规则名称'), '指定低谷价卡')
    await userEvent.click(screen.getByLabelText('调价方式'))
    await userEvent.click(
      screen.getByRole('option', { name: '切换指定价卡 (EXACT_RATE_CARD)' })
    )

    await userEvent.click(screen.getByLabelText('模型'))
    await userEvent.click(screen.getByRole('option', { name: 'deepseek-chat' }))

    await userEvent.click(
      screen.getByLabelText('目标价卡版本（rate_card_price_version_id）')
    )
    await expect
      .element(
        screen.getByRole('option', {
          name: 'deepseek-chat · * · CUSTOMER · CNY · v2',
        })
      )
      .toBeVisible()
    await expect
      .element(
        screen.getByRole('option', {
          name: '* · * · CUSTOMER · CNY · v1',
        })
      )
      .toBeVisible()
    expect(
      screen
        .getByRole('option', { name: 'gpt-4o · * · CUSTOMER · CNY · v3' })
        .query()
    ).toBeNull()
    expect(
      screen
        .getByRole('option', {
          name: 'deepseek-chat · images · CUSTOMER · CNY · v4',
        })
        .query()
    ).toBeNull()

    await userEvent.click(
      screen.getByRole('option', {
        name: 'deepseek-chat · * · CUSTOMER · CNY · v2',
      })
    )

    await userEvent.click(screen.getByLabelText('模型'))
    await userEvent.click(screen.getByRole('option', { name: 'gpt-4o' }))

    await userEvent.click(screen.getByRole('button', { name: '保存调价规则' }))
    await expect
      .element(screen.getByText('请选择切换的目标价卡版本'))
      .toBeVisible()
    expect(adminServer.requestsTo('POST /pricing/modifiers')).toHaveLength(0)
  })

  it('displays live reference margin preview in Simple mode and warns on negative margin', async () => {
    adminServer.on('GET /pricing/versions', () => ({
      body: {
        items: [
          {
            id: '22222222-2222-4222-8222-222222222201',
            model_id: MODEL_ID,
            operation: '*',
            side: 'SUPPLIER',
            currency: 'CNY',
            basis: 'PROVIDER_USAGE',
            rates: {
              input_tokens: { numerator: '2000', denominator: '1' },
              output_tokens: { numerator: '8000', denominator: '1' },
            },
            ceilings: {},
            pricing_spec: {},
            version: 1,
            effective_from: '2026-12-01T00:00:00.000Z',
            source: 'MANUAL',
            source_digest: 'e'.repeat(64),
            created_at: '2026-12-01T00:00:00.000Z',
          },
        ],
      },
    }))

    const { screen } = await renderApp('/pricing')

    await userEvent.click(screen.getByRole('button', { name: '新建价目版本' }))
    await userEvent.fill(screen.getByLabelText('输入单价（¥ / 1M）'), '1')
    await userEvent.fill(screen.getByLabelText('输出单价（¥ / 1M）'), '4')

    await expect
      .element(
        screen.getByText('实时参考毛利预览（存在负毛利，低于参考上游成本）')
      )
      .toBeVisible()
    await expect.element(screen.getByText('4:1 综合毛利 -100.0%')).toBeVisible()

    await userEvent.fill(screen.getByLabelText('输入单价（¥ / 1M）'), '4')
    await userEvent.fill(screen.getByLabelText('输出单价（¥ / 1M）'), '16')

    await expect.element(screen.getByText('4:1 综合毛利 +50.0%')).toBeVisible()
  })

  it('filters EXACT_PRICE override versions by operation and clears stale priceVersionId when operation changes', async () => {
    adminServer.on('GET /pricing/versions', () => ({
      body: {
        items: [
          {
            id: '33333333-3333-4333-8333-333333333301',
            model_id: MODEL_ID,
            operation: 'chat',
            side: 'CUSTOMER',
            currency: 'CNY',
            basis: 'PROVIDER_USAGE',
            rates: { input_tokens: { numerator: '1500', denominator: '1' } },
            ceilings: {},
            pricing_spec: {},
            version: 2,
            effective_from: '2026-12-01T00:00:00.000Z',
            source: 'MANUAL',
            source_digest: 'f'.repeat(64),
            created_at: '2026-12-01T00:00:00.000Z',
          },
          {
            id: '33333333-3333-4333-8333-333333333302',
            model_id: MODEL_ID,
            operation: '*',
            side: 'CUSTOMER',
            currency: 'CNY',
            basis: 'PROVIDER_USAGE',
            rates: { input_tokens: { numerator: '1800', denominator: '1' } },
            ceilings: {},
            pricing_spec: {},
            version: 1,
            effective_from: '2026-12-01T00:00:00.000Z',
            source: 'MANUAL',
            source_digest: '0'.repeat(64),
            created_at: '2026-12-01T00:00:00.000Z',
          },
        ],
      },
    }))

    const { screen } = await renderApp('/pricing?tab=overrides')

    await userEvent.click(screen.getByRole('button', { name: '新建客户覆盖' }))
    await userEvent.click(screen.getByLabelText('覆盖类型'))
    await userEvent.click(
      screen.getByRole('option', { name: '专属价卡 (EXACT_PRICE)' })
    )

    await userEvent.click(screen.getByLabelText('适用操作'))
    await userEvent.click(
      screen.getByRole('option', { name: '文本对话 (chat)' })
    )

    await userEvent.click(screen.getByLabelText('专属客户价卡（CUSTOMER 侧）'))
    await expect
      .element(
        screen.getByRole('option', {
          name: 'deepseek-chat · chat · CNY · v2',
        })
      )
      .toBeVisible()
    await expect
      .element(
        screen.getByRole('option', {
          name: 'deepseek-chat · * · CNY · v1',
        })
      )
      .toBeVisible()
    await userEvent.click(
      screen.getByRole('option', {
        name: 'deepseek-chat · chat · CNY · v2',
      })
    )

    await userEvent.click(screen.getByLabelText('适用操作'))
    await userEvent.click(
      screen.getByRole('option', { name: '图片生成 (images)' })
    )

    await userEvent.click(screen.getByRole('button', { name: '保存覆盖' }))
    await expect
      .element(screen.getByText('请选择专属客户价卡版本'))
      .toBeVisible()
    expect(adminServer.requestsTo('POST /pricing/overrides')).toHaveLength(0)
  })
})
