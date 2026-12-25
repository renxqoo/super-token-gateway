import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { resetCurrencyRegistry } from '@gateway/console-ui/lib/money'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

const MODEL_ID = '77777777-7777-4777-8777-777777777777'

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

describe('V11-12 Admin 3-Mode Pricing (Simple + Extra Items -> Convert to Formula, Cost-Plus, Formula Sandbox)', () => {
  beforeEach(() => {
    adminServer.reset()
    resetCurrencyRegistry()
    useAuthStore.getState().setSession(testSession)
    adminServer.on('GET /currencies', () => ({ body: { items: CURRENCIES } }))
    adminServer.on('GET /models', () => ({ body: { items: MODELS } }))
    adminServer.on('GET /pricing/versions', () => ({ body: { items: [] } }))
  })

  it('supports adding extra billing item in Simple mode and converting to Formula mode', async () => {
    const { screen } = await renderApp('/pricing')

    await userEvent.click(screen.getByRole('button', { name: '新建价目版本' }))
    await userEvent.fill(screen.getByLabelText('输入单价（¥ / 1M）'), '2')
    await userEvent.fill(screen.getByLabelText('输出单价（¥ / 1M）'), '8')

    await userEvent.click(screen.getByRole('button', { name: '添加计费项' }))
    await userEvent.fill(screen.getByLabelText('扩展计费单价'), '0.01')

    await userEvent.click(screen.getByRole('button', { name: '转为公式' }))

    const exprInput = screen.getByLabelText(/定价公式表达式/)
    await expect
      .element(exprInput)
      .toHaveValue(
        'input_tokens / 1e6 * 2 + output_tokens / 1e6 * 8 + requests * 0.01'
      )
  })

  it('runs Cost-Plus preview sandbox and submits cost_plus formula version', async () => {
    adminServer.on('POST /pricing/formula/preview', () => ({
      body: {
        valid: true,
        errors: [],
        uses_supplier_cost: true,
        referenced_dimensions: [],
        referenced_request_metrics: [],
        referenced_attrs: [],
        referenced_custom: [],
        checks: [
          { id: 'non_negative', ok: true, message: 'ok' },
          { id: 'reserve_coverage', ok: true, message: 'ok' },
          { id: 'margin', ok: true, message: 'ok' },
        ],
        samples: [
          {
            label: '标准文本对话',
            actual_atoms: '1200100000',
            reserve_atoms: '1500100000',
            supplier_atoms: '1000000000',
            gross_margin_atoms: '200100000',
            margin_bps: '1667',
            terms: [],
          },
        ],
        display_rates: { prompt: '1.2', completion: '4.8' },
      },
    }))

    adminServer.on('POST /pricing/versions', ({ body }) => ({
      status: 201,
      body: {
        price_version: {
          id: '11111111-1111-4111-8111-111111111111',
          model_id: MODEL_ID,
          operation: 'chat',
          side: 'CUSTOMER',
          currency: 'CNY',
          basis: 'PROVIDER_USAGE',
          rates: {},
          ceilings: {},
          pricing_spec: (body as { pricing_spec: Record<string, unknown> })
            .pricing_spec,
          version: 1,
          effective_from: '2026-12-22T00:00:00.000Z',
          source: 'MANUAL',
          source_digest: 'a'.repeat(64),
          created_at: '2026-12-22T00:00:00.000Z',
        },
      },
    }))

    const { screen } = await renderApp('/pricing')

    await userEvent.click(screen.getByRole('button', { name: '新建价目版本' }))
    await userEvent.click(screen.getByRole('tab', { name: '成本加成' }))
    await userEvent.fill(
      screen.getByLabelText('单次固定附加费（¥，可选）'),
      '0.0001'
    )

    await userEvent.click(
      screen.getByRole('button', { name: '试算与护栏检查' })
    )

    await expect.element(screen.getByText('护栏校验通过')).toBeVisible()
    await expect.element(screen.getByText('标准文本对话')).toBeVisible()
    await expect.element(screen.getByText('¥1.20')).toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '发布价目版本' }))

    const previewReqs = adminServer.requestsTo('POST /pricing/formula/preview')
    expect(previewReqs).toHaveLength(1)
    expect(previewReqs[0]?.body).toMatchObject({
      model_id: MODEL_ID,
      operation: '*',
      side: 'CUSTOMER',
      currency: 'CNY',
      formula: {
        version: 1,
        mode: 'cost_plus',
        expr: 'supplier_cost * 1.20 + 0.0001',
      },
    })

    const createReqs = adminServer.requestsTo('POST /pricing/versions')
    expect(createReqs).toHaveLength(1)
    expect(createReqs[0]?.body).toMatchObject({
      model_id: MODEL_ID,
      side: 'CUSTOMER',
      currency: 'CNY',
      rates: {},
      pricing_spec: {
        formula: {
          version: 1,
          mode: 'cost_plus',
          expr: 'supplier_cost * 1.20 + 0.0001',
        },
      },
    })
  })

  it('displays guardrail errors in Formula mode and submits formula with custom extractor', async () => {
    let previewCount = 0
    adminServer.on('POST /pricing/formula/preview', () => {
      previewCount += 1
      if (previewCount === 1) {
        return {
          body: {
            valid: false,
            errors: ['Formula evaluated to negative cost on probe'],
            uses_supplier_cost: false,
            referenced_dimensions: ['input_tokens'],
            referenced_request_metrics: [],
            referenced_attrs: [],
            referenced_custom: ['compute_seconds'],
            checks: [
              {
                id: 'non_negative',
                ok: false,
                message: 'Negative result detected',
              },
            ],
            samples: [],
            display_rates: { prompt: null, completion: null },
          },
        }
      }
      return {
        body: {
          valid: true,
          errors: [],
          uses_supplier_cost: false,
          referenced_dimensions: ['input_tokens', 'output_tokens'],
          referenced_request_metrics: [],
          referenced_attrs: [],
          referenced_custom: ['compute_seconds'],
          checks: [
            { id: 'non_negative', ok: true, message: 'ok' },
            { id: 'reserve_coverage', ok: true, message: 'ok' },
          ],
          samples: [
            {
              label: '自定义算力探测',
              actual_atoms: '250000000',
              reserve_atoms: '1500000000',
              supplier_atoms: null,
              gross_margin_atoms: null,
              margin_bps: null,
              terms: [{ name: 'compute_fee', amount_major: '0.25' }],
            },
          ],
          display_rates: { prompt: '1', completion: '4' },
        },
      }
    })

    adminServer.on('POST /pricing/versions', ({ body }) => ({
      status: 201,
      body: {
        price_version: {
          id: '22222222-2222-4222-8222-222222222222',
          model_id: MODEL_ID,
          operation: 'chat',
          side: 'CUSTOMER',
          currency: 'CNY',
          basis: 'PROVIDER_USAGE',
          rates: {},
          ceilings: {},
          pricing_spec: (body as { pricing_spec: Record<string, unknown> })
            .pricing_spec,
          version: 1,
          effective_from: '2026-12-22T00:00:00.000Z',
          source: 'MANUAL',
          source_digest: 'b'.repeat(64),
          created_at: '2026-12-22T00:00:00.000Z',
        },
      },
    }))

    const { screen } = await renderApp('/pricing')

    await userEvent.click(screen.getByRole('button', { name: '新建价目版本' }))
    await userEvent.click(screen.getByRole('tab', { name: '公式模式' }))
    await userEvent.click(
      screen.getByRole('button', { name: '自定义响应指标' })
    )

    await userEvent.click(
      screen.getByRole('button', { name: '试算与护栏检查' })
    )
    await expect.element(screen.getByText('护栏校验未通过')).toBeVisible()
    await expect
      .element(screen.getByText('Formula evaluated to negative cost on probe'))
      .toBeVisible()

    await userEvent.click(
      screen.getByRole('button', { name: '试算与护栏检查' })
    )
    await expect.element(screen.getByText('护栏校验通过')).toBeVisible()
    await expect.element(screen.getByText('compute_fee=0.25')).toBeVisible()
    await expect.element(screen.getByText('非负校验')).toBeVisible()
    await expect.element(screen.getByText('预扣覆盖')).toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '发布价目版本' }))

    const createReqs = adminServer.requestsTo('POST /pricing/versions')
    expect(createReqs).toHaveLength(1)
    expect(createReqs[0]?.body).toMatchObject({
      pricing_spec: {
        formula: {
          version: 1,
          mode: 'expression',
          custom_extractors: [
            {
              name: 'compute_seconds',
              source: 'response',
              path: 'usage.compute_seconds',
              default_value: '0',
              ceiling: '30',
            },
          ],
        },
      },
    })
  })

  it('auto-switches operation to videos when selecting video recipe and shows pure modifier 1x under FX in simulator', async () => {
    adminServer.on('POST /pricing/formula/preview', () => ({
      body: {
        valid: true,
        errors: [],
        uses_supplier_cost: false,
        referenced_dimensions: ['video_seconds'],
        referenced_request_metrics: [],
        referenced_attrs: ['resolution', 'has_audio'],
        referenced_custom: [],
        checks: [
          { id: 'compile', ok: true, message: 'ok' },
          { id: 'non_negative', ok: true, message: 'ok' },
          { id: 'margin_positive', ok: false, message: 'negative margin' },
        ],
        samples: [
          {
            label: '5s 720p',
            actual_atoms: '400000000',
            reserve_atoms: '400000000',
            supplier_atoms: '500000000',
            gross_margin_atoms: '-100000000',
            margin_bps: '-2500',
            terms: [
              { name: 'bill_sec', amount_major: '5' },
              { name: 'base', amount_major: '0.08' },
            ],
          },
        ],
        display_rates: { prompt: null, completion: null },
      },
    }))

    const { screen } = await renderApp('/pricing')
    await userEvent.click(screen.getByRole('button', { name: '新建价目版本' }))
    await userEvent.click(screen.getByRole('tab', { name: '公式模式' }))
    await userEvent.click(screen.getByRole('button', { name: '视频规格复合' }))
    await userEvent.click(
      screen.getByRole('button', { name: '试算与护栏检查' })
    )

    await expect
      .element(screen.getByText('护栏通过（存在负毛利告警）'))
      .toBeVisible()
    await expect
      .element(screen.getByText('bill_sec=5 · base=0.08'))
      .toBeVisible()

    const previewReqs = adminServer.requestsTo('POST /pricing/formula/preview')
    expect(previewReqs).toHaveLength(1)
    expect(previewReqs[0]?.body).toMatchObject({ operation: 'videos' })

    await userEvent.click(screen.getByRole('button', { name: '像素面积计费' }))
    await expect
      .element(screen.getByLabelText(/定价公式表达式/))
      .toHaveValue(
        'mp = ceil(max(1, req.megapixels));\nunit = if(attrs.quality == "hd", 0.08, 0.04);\nmp * max(1, images) * unit'
      )

    await userEvent.click(screen.getByRole('button', { name: '长上下文跳档' }))
    await expect
      .element(screen.getByLabelText(/定价公式表达式/))
      .toHaveValue(
        'ctx_in = input_tokens + cached_input_tokens;\nin_rate = if(ctx_in > 128K, 3.0, 1.5);\nout_rate = if(ctx_in > 128K, 12.0, 6.0);\ninput_tokens / 1e6 * in_rate + output_tokens / 1e6 * out_rate'
      )

    await userEvent.click(screen.getByRole('button', { name: 'AI 写公式助手' }))
    await expect.element(screen.getByText('AI 写公式提示词助手')).toBeVisible()
    await userEvent.fill(
      screen.getByLabelText(/粘贴官方定价表/),
      '每 1M 输入 3 元，缓存命中 0.5 元'
    )
    await expect
      .poll(() => {
        const el = screen.getByLabelText(/将复制的完整 Prompt/).element()
        return el instanceof HTMLTextAreaElement ? el.value : ''
      })
      .toContain('每 1M 输入 3 元，缓存命中 0.5 元')
    await expect
      .poll(() => {
        const el = screen.getByLabelText(/将复制的完整 Prompt/).element()
        return el instanceof HTMLTextAreaElement ? el.value : ''
      })
      .toContain('req.megapixels')
  })

  it('displays 1x modifier multiplier (excluding 7.25 FX rate) in standalone simulator tab', async () => {
    adminServer.on('GET /orgs', () => ({ body: { items: [] } }))
    adminServer.on('GET /channels', () => ({ body: { items: [] } }))
    adminServer.on('POST /pricing/simulate', () => ({
      body: {
        rated_at: '2026-12-22T16:00:00Z',
        customer: {
          currency: 'CNY',
          base_currency: 'USD',
          rate_card_id: '88888888-8888-4888-8888-888888888888',
          matched_matrix_index: null,
          matched_cliff_tier_index: null,
          fx_version_id: 'fx-1',
          fx_rate: { numerator: '725', denominator: '100' },
          atom_fx_rate: { numerator: '725', denominator: '100' },
          combined_multiplier: { numerator: '725', denominator: '100' },
          applied_modifiers: [],
          components: [],
          raw_atoms: '435000000',
          clamped_by: null,
          total_atoms: '435000000',
          reservation_atoms: '435000000',
        },
        supplier: null,
        margin: null,
      },
    }))

    const { screen } = await renderApp('/pricing?tab=simulator')
    await userEvent.click(screen.getByRole('button', { name: '开始试算' }))

    await expect.element(screen.getByText('1x')).toBeVisible()
    await expect
      .element(screen.getByText('FX 汇率：7.25（USD → CNY）'))
      .toBeVisible()
  })
})
