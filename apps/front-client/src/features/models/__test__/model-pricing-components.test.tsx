import '@/styles/index.css'
import { type CurrencyMetadata } from '@gateway/console-ui/lib/money'
import { describe, expect, it } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import {
  type MarketplaceModel,
  type MarketplaceModelPricing,
  type PublicRateCardView,
  type PublicTimeWindowModifierView,
} from '@/api/marketplace'
import { ModelCostEstimate } from '../model-cost-estimate'
import { ModelPriceMatrix } from '../model-price-matrix'
import { summarizeModelPricing } from '../model-pricing'
import {
  deriveCardFxAtomRatio,
  estimateRateCardCost,
} from '../model-pricing-estimate'
import {
  formatAtomRationalRate,
  formatModifierMultiplier,
  formatTimeWindow,
} from '../model-pricing-format'

const eurCurrency: CurrencyMetadata = {
  code: 'EUR',
  name: 'Euro',
  symbol: '€',
  decimals: 9,
  minor_digits: 2,
  kind: 'FIAT',
  settlement_enabled: true,
  fiat_payment_enabled: true,
}

const textCardCny: PublicRateCardView = {
  id: 'card-chat-cny',
  operation: 'chat',
  currency: 'CNY',
  basis: 'PROVIDER_USAGE',
  rates: {
    input_tokens: { numerator: '10000', denominator: '1' },
    cached_input_tokens: { numerator: '2500', denominator: '1' },
    output_tokens: { numerator: '30000', denominator: '1' },
  },
  ceilings: {
    input_tokens: '256000',
    output_tokens: '16384',
  },
  pricing_spec: {
    reasoning_rate: { numerator: '40000', denominator: '1' },
    cliff: {
      driver: ['input_tokens'],
      tiers: [
        {
          min_driver: '0',
          rates: {
            input_tokens: { numerator: '10000', denominator: '1' },
            output_tokens: { numerator: '30000', denominator: '1' },
          },
        },
        {
          min_driver: '128000',
          rates: {
            input_tokens: { numerator: '20000', denominator: '1' },
            output_tokens: { numerator: '60000', denominator: '1' },
          },
        },
      ],
    },
    min_charge_atoms: '100000000',
    max_charge_atoms: '50000000000',
  },
  version: 2,
  effective_from: '2026-01-01T00:00:00.000Z',
}

const imageCardEur: PublicRateCardView = {
  id: 'card-images-eur',
  operation: 'images',
  currency: 'EUR',
  basis: 'PROVIDER_USAGE',
  rates: {},
  ceilings: { images: '10' },
  pricing_spec: {
    matrix: [
      {
        match: { size: '1024x1024', quality: 'high' },
        rates: { images: { numerator: '150000000', denominator: '1' } },
      },
      {
        match: { size: '512x512', quality: 'standard' },
        rates: { images: { numerator: '40000000', denominator: '1' } },
      },
    ],
  },
  version: 1,
  effective_from: '2026-01-01T00:00:00.000Z',
}

const videoCardCny: PublicRateCardView = {
  id: 'card-videos-cny',
  operation: 'videos',
  currency: 'CNY',
  basis: 'PROVIDER_USAGE',
  rates: {},
  ceilings: { video_seconds: '60' },
  pricing_spec: {
    matrix: [
      {
        match: { resolution: '1080p', has_audio: true },
        rates: {
          video_seconds: { numerator: '1500000000', denominator: '1' },
        },
        quantizers: {
          video_seconds: { min_units: '5', step: '1' },
        },
      },
      {
        match: { resolution: '720p', has_audio: false },
        rates: {
          video_seconds: { numerator: '800000000', denominator: '1' },
        },
        quantizers: {
          video_seconds: { min_units: '5', step: '1' },
        },
      },
    ],
  },
  version: 1,
  effective_from: '2026-01-01T00:00:00.000Z',
}

const offPeakActive: PublicTimeWindowModifierView = {
  id: 'mod-night-half',
  name: '闲时五折优惠',
  layer: 'PRODUCT',
  kind: 'MULTIPLIER',
  stacking: 'MULTIPLY',
  priority: 10,
  time_windows: [
    {
      timezone: 'Asia/Shanghai',
      start_minute: 30,
      end_minute: 510,
    },
  ],
  match: { side: 'CUSTOMER', model: 'omni-pro' },
  multiplier_numerator: '1',
  multiplier_denominator: '2',
  active_now: true,
}

const weekendInactive: PublicTimeWindowModifierView = {
  id: 'mod-weekend',
  name: '周末八折',
  layer: 'PRODUCT',
  kind: 'MULTIPLIER',
  stacking: 'MULTIPLY',
  priority: 20,
  time_windows: [
    {
      timezone: 'UTC',
      days_of_week: [0, 6],
      start_minute: 0,
      end_minute: 1440,
    },
  ],
  match: { side: 'CUSTOMER', model: 'omni-pro' },
  multiplier_numerator: '4',
  multiplier_denominator: '5',
  active_now: false,
}

const fullPricing: MarketplaceModelPricing = {
  display_currency: 'CNY',
  customer_rates: {
    currency: 'CNY',
    source_currency: 'CNY',
    fx_applied: false,
    operation: 'chat',
    basis: 'PROVIDER_USAGE',
    input: '10',
    output: '30',
    cache_read: '2.5',
    reasoning: '40',
  },
  rate_cards: [textCardCny, imageCardEur, videoCardCny],
  time_window_modifiers: [offPeakActive, weekendInactive],
}

describe('model pricing calculations and formatting', () => {
  it('formats atom rationals, time windows, and modifiers cleanly', () => {
    expect(
      formatAtomRationalRate(
        { numerator: '10000', denominator: '1' },
        'input_tokens',
        'CNY'
      )
    ).toBe('¥10.00 / 1M')
    expect(
      formatAtomRationalRate(
        { numerator: '150000000', denominator: '1' },
        'images',
        'EUR',
        [eurCurrency]
      )
    ).toBe('€0.15 / 张')
    expect(
      formatAtomRationalRate(
        { numerator: '1500000000', denominator: '1' },
        'video_seconds',
        'CNY'
      )
    ).toBe('¥1.50 / 秒')
    expect(formatTimeWindow(offPeakActive.time_windows[0]!)).toBe(
      '每天 00:30–08:30 (Asia/Shanghai)'
    )
    expect(formatTimeWindow(weekendInactive.time_windows[0]!)).toBe(
      '周末 00:00–24:00 (UTC)'
    )
    expect(formatModifierMultiplier(offPeakActive)).toBe('0.5x（5 折）')
    expect(formatModifierMultiplier(weekendInactive)).toBe('0.8x（8 折）')
  })

  it('computes exact cliff tier, reasoning, off-peak multiplier, and min/max clamping', () => {
    const base = estimateRateCardCost({
      card: textCardCny,
      usage: {
        input_tokens: '100000',
        cached_input_tokens: '40000',
        output_tokens: '20000',
        reasoning_tokens: '10000',
      },
    })
    expect(base.matchedCliffMinDriver).toBe('0')
    expect(base.formattedTotal).toBe('¥1.80')

    const offPeak = estimateRateCardCost({
      card: textCardCny,
      usage: {
        input_tokens: '100000',
        cached_input_tokens: '40000',
        output_tokens: '20000',
        reasoning_tokens: '10000',
      },
      multiplier: { numerator: '1', denominator: '2' },
    })
    expect(offPeak.formattedTotal).toBe('¥0.90')
    expect(offPeak.formattedPreModifier).toBe('¥1.80')
    expect(offPeak.formattedSavings).toBe('¥0.90')

    const highTier = estimateRateCardCost({
      card: textCardCny,
      usage: {
        input_tokens: '150000',
        output_tokens: '20000',
      },
    })
    expect(highTier.matchedCliffMinDriver).toBe('128000')
    expect(highTier.formattedTotal).toBe('¥4.20')

    const minClamped = estimateRateCardCost({
      card: textCardCny,
      usage: { input_tokens: '100', output_tokens: '10' },
    })
    expect(minClamped.clampedBy).toBe('MIN_CHARGE')
    expect(minClamped.formattedTotal).toBe('¥0.10')
  })

  it('quantizes video seconds by min_units and step and supports FX-converted cards', () => {
    const shortVideo = estimateRateCardCost({
      card: videoCardCny,
      matrixIndex: 0,
      usage: { video_seconds: '3' },
    })
    expect(shortVideo.formattedTotal).toBe('¥7.50')
    expect(shortVideo.breakdown[0]?.quantizedQuantity).toBe('5')

    const fractionalVideo = estimateRateCardCost({
      card: videoCardCny,
      matrixIndex: 0,
      usage: { video_seconds: '5.2' },
    })
    expect(fractionalVideo.formattedTotal).toBe('¥9.00')
    expect(fractionalVideo.breakdown[0]?.quantizedQuantity).toBe('6')

    const usdCard: PublicRateCardView = {
      id: 'usd-chat',
      operation: 'chat',
      currency: 'USD',
      basis: 'PROVIDER_USAGE',
      rates: {
        input_tokens: { numerator: '3000', denominator: '1' },
        output_tokens: { numerator: '15000', denominator: '1' },
      },
      ceilings: {},
      pricing_spec: {},
      version: 1,
      effective_from: '2026-01-01T00:00:00.000Z',
    }
    const fxRatio = deriveCardFxAtomRatio(
      usdCard,
      {
        currency: 'CNY',
        source_currency: 'USD',
        fx_applied: true,
        operation: 'chat',
        basis: 'PROVIDER_USAGE',
        input: '21.6',
        output: '108',
      },
      'CNY'
    )
    expect(fxRatio).toEqual({ numerator: 36n, denominator: 5n })
    const converted = estimateRateCardCost({
      card: usdCard,
      usage: { input_tokens: '100000', output_tokens: '20000' },
      fxAtomRatio: fxRatio,
      outputCurrency: 'CNY',
    })
    expect(converted.currency).toBe('CNY')
    expect(converted.formattedTotal).toBe('¥4.32')
  })

  it('symptom: double-bills reasoning_tokens instead of subtracting from inclusive output_tokens', () => {
    const reasoningOnly = estimateRateCardCost({
      card: textCardCny,
      usage: {
        input_tokens: '0',
        output_tokens: '10000',
        reasoning_tokens: '10000',
      },
    })
    expect(reasoningOnly.formattedTotal).toBe('¥0.40')
    expect(reasoningOnly.breakdown.map((b) => b.dimension)).toEqual([
      'reasoning_tokens',
    ])

    const mixed = estimateRateCardCost({
      card: textCardCny,
      usage: {
        input_tokens: '0',
        output_tokens: '30000',
        reasoning_tokens: '10000',
      },
    })
    expect(mixed.formattedTotal).toBe('¥1.00')
    const outItem = mixed.breakdown.find((b) => b.dimension === 'output_tokens')
    const reasonItem = mixed.breakdown.find(
      (b) => b.dimension === 'reasoning_tokens'
    )
    expect(outItem?.rawQuantity).toBe('20000')
    expect(reasonItem?.rawQuantity).toBe('10000')
  })

  it('symptom: disables progressive bands globally when cliff exists and double-counts cache_write driver tokens', () => {
    const hybridCard: PublicRateCardView = {
      id: 'card-hybrid',
      operation: 'chat',
      currency: 'USD',
      basis: 'PROVIDER_USAGE',
      rates: {
        input_tokens: { numerator: '1000', denominator: '1' },
        output_tokens: { numerator: '5000', denominator: '1' },
      },
      ceilings: {},
      pricing_spec: {
        progressive: {
          output_tokens: [
            { up_to: '10000', rate: { numerator: '2000', denominator: '1' } },
            { up_to: null, rate: { numerator: '4000', denominator: '1' } },
          ],
        },
        cliff: {
          driver: [
            'input_tokens',
            'cache_write_tokens',
            'cache_write_5m_tokens',
            'cache_write_1h_tokens',
          ],
          tiers: [
            {
              min_driver: '0',
              rates: {
                input_tokens: { numerator: '1000', denominator: '1' },
              },
            },
            {
              min_driver: '200000',
              rates: {
                input_tokens: { numerator: '3000', denominator: '1' },
              },
            },
          ],
        },
      },
      version: 1,
      effective_from: '2026-01-01T00:00:00.000Z',
    }

    const res = estimateRateCardCost({
      card: hybridCard,
      usage: {
        input_tokens: '120000',
        cache_write_tokens: '60000',
        cache_write_5m_tokens: '40000',
        cache_write_1h_tokens: '20000',
        output_tokens: '20000',
      },
    })
    expect(res.matchedCliffTierIndex).toBe(0)
    expect(res.formattedTotal).toBe('$0.18')
  })
})

describe('ModelPriceMatrix component', () => {
  it('renders multimodal rate cards, matrix tables, cliff tiers, min/max clamps, and active time windows', async () => {
    const screen = await render(
      <ModelPriceMatrix
        pricing={fullPricing}
        orgCurrency='CNY'
        currencies={[eurCurrency]}
      />
    )

    await expect.element(screen.getByText('多模态价格矩阵')).toBeVisible()
    await expect.element(screen.getByText('闲时五折优惠')).toBeVisible()
    await expect.element(screen.getByText('闲时优惠生效中')).toBeVisible()
    await expect.element(screen.getByText('0.5x（5 折）')).toBeVisible()
    await expect
      .element(screen.getByText('每天 00:30–08:30 (Asia/Shanghai)'))
      .toBeVisible()
    await expect.element(screen.getByText('非当前时段')).toBeVisible()

    await expect.element(screen.getByText('¥10.00 / 1M').first()).toBeVisible()
    await expect.element(screen.getByText('¥40.00 / 1M')).toBeVisible()
    await expect.element(screen.getByText('≥ 128,000')).toBeVisible()
    await expect.element(screen.getByText('单笔保底：¥0.10')).toBeVisible()
    await expect.element(screen.getByText('单笔封顶：¥50.00')).toBeVisible()

    await expect.element(screen.getByText('1024x1024')).toBeVisible()
    await expect.element(screen.getByText('€0.15 / 张')).toBeVisible()

    await expect.element(screen.getByText('1080p')).toBeVisible()
    await expect.element(screen.getByText('带音频')).toBeVisible()
    await expect.element(screen.getByText('¥1.50 / 秒')).toBeVisible()
    await expect
      .element(screen.getByText('起算 5秒 · 步长 1秒').first())
      .toBeVisible()
  })
})

describe('ModelCostEstimate component', () => {
  it('updates estimate across tokens, cliff tiers, off-peak toggle, image matrix, and video quantizer', async () => {
    const screen = await render(
      <ModelCostEstimate
        pricing={fullPricing}
        orgCurrency='CNY'
        currencies={[eurCurrency]}
      />
    )

    await expect
      .element(screen.getByTestId('cost-estimate-total'))
      .toHaveTextContent('¥1.60')

    await userEvent.click(
      screen.getByRole('button', { name: /闲时五折优惠 · 0\.5x/ })
    )
    await expect
      .element(screen.getByTestId('cost-estimate-total'))
      .toHaveTextContent('¥0.80')
    await expect.element(screen.getByText('省 ¥0.80')).toBeVisible()

    await userEvent.click(
      screen.getByRole('button', { name: '标准价（高峰）' })
    )
    await userEvent.clear(screen.getByLabelText('输入 Token'))
    await userEvent.fill(screen.getByLabelText('输入 Token'), '150000')
    await expect
      .element(screen.getByTestId('cost-estimate-total'))
      .toHaveTextContent('¥4.20')
    await expect
      .element(screen.getByText('命中阶梯档位：≥ 128,000'))
      .toBeVisible()

    await userEvent.click(
      screen.getByRole('button', { name: '图像生成 (images) · EUR' })
    )
    await expect
      .element(screen.getByTestId('cost-estimate-total'))
      .toHaveTextContent('€0.15')
    await userEvent.click(
      screen.getByRole('button', { name: '尺寸: 512x512 · 画质: standard' })
    )
    await userEvent.clear(screen.getByLabelText('图像数量'))
    await userEvent.fill(screen.getByLabelText('图像数量'), '4')
    await expect
      .element(screen.getByTestId('cost-estimate-total'))
      .toHaveTextContent('€0.16')

    await userEvent.click(
      screen.getByRole('button', { name: '视频生成 (videos) · CNY' })
    )
    await userEvent.clear(screen.getByLabelText(/视频时长 \(秒\)/))
    await userEvent.fill(screen.getByLabelText(/视频时长 \(秒\)/), '3')
    await expect
      .element(screen.getByTestId('cost-estimate-total'))
      .toHaveTextContent('¥7.50')
    await expect.element(screen.getByText(/3 → 量化 5/)).toBeVisible()
  })

  it('symptom: formula rate cards never render blank or misreport ¥0.00 in ModelPriceMatrix and ModelCostEstimate', async () => {
    const formulaPricing: MarketplaceModelPricing = {
      display_currency: 'CNY',
      customer_rates: null,
      time_window_modifiers: [],
      rate_cards: [
        {
          id: 'card-formula-cny',
          operation: '*',
          currency: 'CNY',
          basis: 'PROVIDER_USAGE',
          rates: {},
          ceilings: {},
          pricing_spec: {
            formula: {
              version: 1,
              mode: 'expression',
              expr: 'input_cost = input_tokens / 1e6 * 3.5;\noutput_cost = output_tokens / 1e6 * 14.0;\ninput_cost + output_cost',
            },
          },
          version: 1,
          effective_from: '2026-12-23T00:00:00.000Z',
        },
        {
          id: 'card-cost-plus-usd',
          operation: 'chat',
          currency: 'USD',
          basis: 'PROVIDER_USAGE',
          rates: {},
          ceilings: {},
          pricing_spec: {
            formula: {
              version: 1,
              mode: 'cost_plus',
              expr: 'supplier_cost * 1.25',
            },
          },
          version: 1,
          effective_from: '2026-12-23T00:00:00.000Z',
        },
      ],
    }

    const matrixScreen = await render(
      <ModelPriceMatrix pricing={formulaPricing} orgCurrency='CNY' />
    )
    await expect.element(matrixScreen.getByText('公式计价')).toBeVisible()
    await expect
      .element(matrixScreen.getByText(/按自定义公式实时计费/))
      .toBeVisible()
    await expect
      .element(matrixScreen.getByText('查看计费公式源码'))
      .toBeVisible()
    await expect
      .element(matrixScreen.getByText(/input_tokens \/ 1e6 \* 3\.5/))
      .not.toBeVisible()
    await userEvent.click(matrixScreen.getByText('查看计费公式源码'))
    await expect
      .element(matrixScreen.getByText(/input_tokens \/ 1e6 \* 3\.5/))
      .toBeVisible()
    await expect.element(matrixScreen.getByText('成本加成公式')).toBeVisible()

    const estScreen = await render(
      <ModelCostEstimate pricing={formulaPricing} orgCurrency='CNY' />
    )
    await expect
      .element(estScreen.getByTestId('cost-estimate-total'))
      .toHaveTextContent('¥0.63')

    await userEvent.click(
      estScreen.getByRole('button', { name: '文本对话 (chat) · USD' })
    )
    await expect
      .element(estScreen.getByTestId('cost-estimate-total'))
      .toHaveTextContent('按实际结算核算')
    await expect.element(estScreen.getByText(/成本加成动态公式/)).toBeVisible()
  })

  it('symptom: CNY formula card alongside USD standard card never leaks USD rates in summarizeModelPricing', () => {
    const usdStandardCard: PublicRateCardView = {
      id: 'card-usd-std',
      operation: 'chat',
      currency: 'USD',
      basis: 'PROVIDER_USAGE',
      rates: {
        input_tokens: { numerator: '500', denominator: '1' },
        output_tokens: { numerator: '2000', denominator: '1' },
      },
      ceilings: {},
      pricing_spec: {},
      version: 1,
      effective_from: '2026-12-01T00:00:00.000Z',
    }
    const cnyFormulaNoSummary: PublicRateCardView = {
      id: 'card-cny-formula-bare',
      operation: '*',
      currency: 'CNY',
      basis: 'PROVIDER_USAGE',
      rates: {},
      ceilings: {},
      pricing_spec: {
        formula: {
          version: 1,
          mode: 'expression',
          expr: 'input_tokens / 1e6 * 3.5 + output_tokens / 1e6 * 14',
        },
      },
      version: 1,
      effective_from: '2026-12-01T00:00:00.000Z',
    }

    const bareModel: Pick<MarketplaceModel, 'pricing'> = {
      pricing: {
        display_currency: 'CNY',
        customer_rates: {
          currency: 'CNY',
          source_currency: 'CNY',
          fx_applied: false,
          operation: '*',
          basis: 'PROVIDER_USAGE',
          pricing_mode: 'FORMULA',
        },
        rate_cards: [cnyFormulaNoSummary, usdStandardCard],
        time_window_modifiers: [],
      },
    }
    const bareSummary = summarizeModelPricing(bareModel, 'CNY')
    expect(bareSummary.isFormula).toBe(true)
    expect(bareSummary.displayCurrency).toBe('CNY')
    expect(bareSummary.items).toHaveLength(1)
    expect(bareSummary.items[0]?.label).toBe('公式计价')
    expect(bareSummary.items[0]?.value).toBe('按公式实时计费')
    expect(bareSummary.items.some((item) => item.value.includes('$'))).toBe(
      false
    )

    const withSummaryModel: Pick<MarketplaceModel, 'pricing'> = {
      pricing: {
        display_currency: 'CNY',
        customer_rates: {
          currency: 'CNY',
          source_currency: 'CNY',
          fx_applied: false,
          operation: '*',
          basis: 'PROVIDER_USAGE',
          pricing_mode: 'FORMULA',
          unit_label: '1M',
          input: '3.5',
          output: '14',
        },
        rate_cards: [cnyFormulaNoSummary, usdStandardCard],
        time_window_modifiers: [],
      },
    }
    const withSummary = summarizeModelPricing(withSummaryModel, 'CNY')
    expect(withSummary.isFormula).toBe(true)
    expect(withSummary.displayCurrency).toBe('CNY')
    expect(withSummary.items.map((item) => item.value)).toEqual([
      '¥3.50 / 1M',
      '¥14.00 / 1M',
    ])
    expect(withSummary.items.some((item) => item.value.includes('$'))).toBe(
      false
    )
  })
})
