import { describe, expect, it } from 'vitest'
import {
  type MarketplaceModel,
  type PublicRateCardView,
} from '@/api/marketplace'
import {
  deriveCardFxAtomRatio,
  estimateRateCardCost,
} from '@/features/models/model-pricing-estimate'
import { validatePlaygroundRun } from '@/features/playground/playground-types'
import { estimatePlaygroundUsageCost } from '@/features/playground/playground-usage'

describe('kernel-delegated model pricing estimator regressions', () => {
  it('symptom: zero-usage MIN_CHARGE skips floor clamp when raw atoms are 0', () => {
    const minChargeCard: PublicRateCardView = {
      id: 'card-min-zero',
      operation: 'chat',
      currency: 'USD',
      basis: 'PROVIDER_USAGE',
      rates: {
        input_tokens: { numerator: '1000', denominator: '1' },
        output_tokens: { numerator: '2000', denominator: '1' },
      },
      ceilings: {},
      pricing_spec: {
        min_charge_atoms: '50000000',
      },
      version: 1,
      effective_from: '2026-01-01T00:00:00.000Z',
    }

    const res = estimateRateCardCost({
      card: minChargeCard,
      usage: { input_tokens: '0', output_tokens: '0' },
    })
    expect(res.clampedBy).toBe('MIN_CHARGE')
    expect(res.totalAtoms).toBe(50_000_000n)
    expect(res.formattedTotal).toBe('$0.05')

    const minFormulaCard: PublicRateCardView = {
      id: 'card-formula-min-zero',
      operation: 'chat',
      currency: 'USD',
      basis: 'PROVIDER_USAGE',
      rates: {},
      ceilings: {},
      pricing_spec: {
        min_charge_atoms: '25000000',
        formula: {
          version: 1,
          mode: 'expression',
          expr: 'input_tokens / 1e6 * 2.0',
        },
      },
      version: 1,
      effective_from: '2026-01-01T00:00:00.000Z',
    }
    const formulaRes = estimateRateCardCost({
      card: minFormulaCard,
      usage: { input_tokens: '0' },
    })
    expect(formulaRes.clampedBy).toBe('MIN_CHARGE')
    expect(formulaRes.totalAtoms).toBe(25_000_000n)
    expect(formulaRes.formattedTotal).toBe('$0.025')
  })

  it('symptom: partitioned media tokens and 12h cache writes double-charge against inclusive totals', () => {
    const partitionedMediaCard: PublicRateCardView = {
      id: 'card-partitioned-media',
      operation: 'chat',
      currency: 'USD',
      basis: 'PROVIDER_USAGE',
      rates: {
        input_tokens: { numerator: '1000', denominator: '1' },
        image_input_tokens: { numerator: '5000', denominator: '1' },
        output_tokens: { numerator: '2000', denominator: '1' },
        audio_output_tokens: { numerator: '8000', denominator: '1' },
      },
      ceilings: {},
      pricing_spec: {
        media_pricing: 'partitioned',
      },
      version: 1,
      effective_from: '2026-01-01T00:00:00.000Z',
    }

    const mediaRes = estimateRateCardCost({
      card: partitionedMediaCard,
      usage: {
        input_tokens: '10000',
        image_input_tokens: '4000',
        output_tokens: '5000',
        audio_output_tokens: '2000',
      },
    })
    expect(mediaRes.totalAtoms).toBe(48_000_000n)
    expect(mediaRes.formattedTotal).toBe('$0.048')
    expect(
      mediaRes.breakdown.find((item) => item.dimension === 'input_tokens')
        ?.rawQuantity
    ).toBe('6000')
    expect(
      mediaRes.breakdown.find((item) => item.dimension === 'output_tokens')
        ?.rawQuantity
    ).toBe('3000')

    const cache12hCard: PublicRateCardView = {
      id: 'card-cache-12h',
      operation: 'chat',
      currency: 'USD',
      basis: 'PROVIDER_USAGE',
      rates: {
        input_tokens: { numerator: '1000', denominator: '1' },
        cache_write_tokens: { numerator: '2000', denominator: '1' },
        cache_write_12h_tokens: { numerator: '8000', denominator: '1' },
      },
      ceilings: {},
      pricing_spec: {},
      version: 1,
      effective_from: '2026-01-01T00:00:00.000Z',
    }

    const cacheRes = estimateRateCardCost({
      card: cache12hCard,
      usage: {
        input_tokens: '0',
        cache_write_tokens: '10000',
        cache_write_12h_tokens: '3000',
      },
    })
    expect(cacheRes.totalAtoms).toBe(38_000_000n)
    expect(cacheRes.formattedTotal).toBe('$0.038')
    expect(
      cacheRes.breakdown.find((item) => item.dimension === 'cache_write_tokens')
        ?.rawQuantity
    ).toBe('7000')
  })

  it('symptom: REQUEST_COMPLETION and INPUT_CHARACTERS basis ignore kernel basis rules', () => {
    const reqCompletionCard: PublicRateCardView = {
      id: 'card-req-completion',
      operation: 'moderations',
      currency: 'USD',
      basis: 'REQUEST_COMPLETION',
      rates: {
        requests: { numerator: '15000000', denominator: '1' },
      },
      ceilings: {},
      pricing_spec: {},
      version: 1,
      effective_from: '2026-01-01T00:00:00.000Z',
    }

    const reqRes = estimateRateCardCost({
      card: reqCompletionCard,
      usage: { requests: '5', input_tokens: '999999' },
    })
    expect(reqRes.totalAtoms).toBe(15_000_000n)
    expect(reqRes.formattedTotal).toBe('$0.015')

    const inputCharsCard: PublicRateCardView = {
      id: 'card-input-chars',
      operation: 'speech',
      currency: 'USD',
      basis: 'INPUT_CHARACTERS',
      rates: {
        characters: { numerator: '15000', denominator: '1' },
        requests: { numerator: '5000000', denominator: '1' },
      },
      ceilings: {},
      pricing_spec: {},
      version: 1,
      effective_from: '2026-01-01T00:00:00.000Z',
    }

    const charRes = estimateRateCardCost({
      card: inputCharsCard,
      usage: { characters: '10000', requests: '99' },
    })
    expect(charRes.totalAtoms).toBe(155_000_000n)
    expect(charRes.formattedTotal).toBe('$0.155')
  })

  it('symptom: formula cards referencing ctx, attrs, characters, est_input_tokens, and output_bound throw instead of evaluating', () => {
    const formulaCard: PublicRateCardView = {
      id: 'card-formula-ctx',
      operation: 'responses',
      currency: 'USD',
      basis: 'PROVIDER_USAGE',
      rates: {},
      ceilings: {},
      pricing_spec: {
        formula: {
          version: 1,
          mode: 'expression',
          expr: 'base = (ctx.operation == "responses" ? 0.5 : 0.1) + (attrs.hd ? 0.25 : 0); chars = characters / 1000 * 0.1; est = req.est_input_tokens / 1e6 * 2.0 + req.output_bound / 1e6 * 4.0; base + chars + est',
        },
      },
      version: 1,
      effective_from: '2026-01-01T00:00:00.000Z',
    }

    const res = estimateRateCardCost({
      card: formulaCard,
      modelPublicId: 'gpt-5-pro',
      attrs: { hd: true },
      usage: {
        input_tokens: '500000',
        output_tokens: '250000',
        characters: '2000',
      },
    })
    expect(res.formulaUnavailableReason).toBeNull()
    expect(res.totalAtoms).toBe(2_950_000_000n)
    expect(res.formattedTotal).toBe('$2.95')
  })

  it('symptom: FX conversion fails on formula, cliff-only, progressive-only, and secondary-operation cards', () => {
    const fxAtomRates = { USD: { numerator: '36', denominator: '5' } }

    const formulaUsdCard: PublicRateCardView = {
      id: 'card-formula-usd',
      operation: 'chat',
      currency: 'USD',
      basis: 'PROVIDER_USAGE',
      rates: {},
      ceilings: {},
      pricing_spec: {
        min_charge_atoms: '100000000',
        formula: {
          version: 1,
          mode: 'expression',
          expr: 'input_tokens / 1e6 * 1.0 + output_tokens / 1e6 * 5.0',
        },
      },
      version: 1,
      effective_from: '2026-01-01T00:00:00.000Z',
    }

    const fxForFormula = deriveCardFxAtomRatio(
      formulaUsdCard,
      null,
      'CNY',
      undefined,
      fxAtomRates,
      'CNY'
    )
    expect(fxForFormula).toEqual({ numerator: 36n, denominator: 5n })
    const formulaCny = estimateRateCardCost({
      card: formulaUsdCard,
      usage: { input_tokens: '1000000', output_tokens: '0' },
      fxAtomRatio: fxForFormula,
      outputCurrency: 'CNY',
    })
    expect(formulaCny.currency).toBe('CNY')
    expect(formulaCny.fxConverted).toBe(true)
    expect(formulaCny.formattedTotal).toBe('¥7.20')

    const formulaCnyFloor = estimateRateCardCost({
      card: formulaUsdCard,
      usage: { input_tokens: '0', output_tokens: '0' },
      fxAtomRatio: fxForFormula,
      outputCurrency: 'CNY',
    })
    expect(formulaCnyFloor.clampedBy).toBe('MIN_CHARGE')
    expect(formulaCnyFloor.formattedTotal).toBe('¥0.72')

    const cliffOnlyCard: PublicRateCardView = {
      id: 'card-cliff-only-usd',
      operation: 'responses',
      currency: 'USD',
      basis: 'PROVIDER_USAGE',
      rates: {},
      ceilings: {},
      pricing_spec: {
        cliff: {
          driver: ['input_tokens'],
          tiers: [
            {
              min_driver: '0',
              rates: {
                input_tokens: { numerator: '1000', denominator: '1' },
              },
            },
            {
              min_driver: '100000',
              rates: {
                input_tokens: { numerator: '2000', denominator: '1' },
              },
            },
          ],
        },
      },
      version: 1,
      effective_from: '2026-01-01T00:00:00.000Z',
    }
    const fxForCliff = deriveCardFxAtomRatio(
      cliffOnlyCard,
      {
        currency: 'CNY',
        source_currency: 'USD',
        fx_applied: true,
        fx_atom_rate: { numerator: '36', denominator: '5' },
        operation: 'chat',
        basis: 'PROVIDER_USAGE',
      },
      'CNY'
    )
    const cliffCny = estimateRateCardCost({
      card: cliffOnlyCard,
      usage: { input_tokens: '100000' },
      fxAtomRatio: fxForCliff,
      outputCurrency: 'CNY',
    })
    expect(cliffCny.formattedTotal).toBe('¥1.44')

    const progressiveOnlyCard: PublicRateCardView = {
      id: 'card-prog-only-usd',
      operation: 'embeddings',
      currency: 'USD',
      basis: 'PROVIDER_USAGE',
      rates: {},
      ceilings: {},
      pricing_spec: {
        progressive: {
          input_tokens: [
            { up_to: '100000', rate: { numerator: '1000', denominator: '1' } },
            { up_to: null, rate: { numerator: '500', denominator: '1' } },
          ],
        },
      },
      version: 1,
      effective_from: '2026-01-01T00:00:00.000Z',
    }
    const fxForProg = deriveCardFxAtomRatio(
      progressiveOnlyCard,
      null,
      'CNY',
      undefined,
      fxAtomRates,
      'CNY'
    )
    const progCny = estimateRateCardCost({
      card: progressiveOnlyCard,
      usage: { input_tokens: '200000' },
      fxAtomRatio: fxForProg,
      outputCurrency: 'CNY',
    })
    expect(progCny.formattedTotal).toBe('¥1.08')
  })

  it('symptom: reasoning_tokens without output_tokens throws or diverges from kernel inclusive output_tokens semantics', () => {
    const reasoningCard: PublicRateCardView = {
      id: 'card-reasoning-usd',
      operation: 'chat',
      currency: 'USD',
      basis: 'PROVIDER_USAGE',
      rates: {
        input_tokens: { numerator: '1000', denominator: '1' },
        output_tokens: { numerator: '3000', denominator: '1' },
      },
      ceilings: {},
      pricing_spec: {
        reasoning_rate: { numerator: '5000', denominator: '1' },
      },
      version: 1,
      effective_from: '2026-01-01T00:00:00.000Z',
    }

    const omittedOutput = estimateRateCardCost({
      card: reasoningCard,
      usage: { reasoning_tokens: '10000' },
    })
    expect(omittedOutput.totalAtoms).toBe(50_000_000n)
    expect(omittedOutput.formattedTotal).toBe('$0.05')
    expect(omittedOutput.breakdown.map((b) => b.dimension)).toEqual([
      'reasoning_tokens',
    ])

    const smallerOutput = estimateRateCardCost({
      card: reasoningCard,
      usage: { output_tokens: '4000', reasoning_tokens: '10000' },
    })
    expect(smallerOutput.totalAtoms).toBe(50_000_000n)
    expect(smallerOutput.formattedTotal).toBe('$0.05')
  })

  it('symptom: Playground usage estimator ignores active time_window_modifiers and compare mode misses targetModelB validation', () => {
    const model: MarketplaceModel = {
      id: 'm-offpeak',
      public_id: 'deepseek-r1',
      display_name: 'DeepSeek R1',
      provider_family: 'deepseek',
      capabilities: ['text'],
      context_window: 128000,
      max_output_tokens: 8192,
      enabled: true,
      created_at: '2026-12-01T00:00:00.000Z',
      available_routes: 1,
      pricing: {
        display_currency: 'USD',
        customer_rates: null,
        rate_cards: [
          {
            id: 'rc-chat',
            operation: 'chat',
            currency: 'USD',
            basis: 'PROVIDER_USAGE',
            rates: {
              input_tokens: { numerator: '10000', denominator: '1' },
              output_tokens: { numerator: '20000', denominator: '1' },
            },
            ceilings: {},
            pricing_spec: {},
            version: 1,
            effective_from: '2026-12-01T00:00:00.000Z',
          },
        ],
        time_window_modifiers: [
          {
            id: 'mod-active-half',
            name: '闲时五折',
            layer: 'PRODUCT',
            kind: 'MULTIPLIER',
            stacking: 'MULTIPLY',
            priority: 10,
            time_windows: [
              { timezone: 'UTC', start_minute: 0, end_minute: 1440 },
            ],
            match: { side: 'CUSTOMER', model: 'deepseek-r1' },
            multiplier_numerator: '1',
            multiplier_denominator: '2',
            active_now: true,
          },
          {
            id: 'mod-inactive',
            name: '周末九折',
            layer: 'PRODUCT',
            kind: 'MULTIPLIER',
            stacking: 'MULTIPLY',
            priority: 20,
            time_windows: [
              { timezone: 'UTC', start_minute: 0, end_minute: 1440 },
            ],
            match: { side: 'CUSTOMER', model: 'deepseek-r1' },
            multiplier_numerator: '9',
            multiplier_denominator: '10',
            active_now: false,
          },
        ],
      },
    }

    const cost = estimatePlaygroundUsageCost(
      model,
      'chat',
      { inputTokens: 100000, outputTokens: 50000 },
      'USD'
    )
    expect(cost).toBe('$1.00')

    expect(
      validatePlaygroundRun({
        orgId: 'org-1',
        scopeLabel: '组织',
        apiKey: 'sk_live_test',
        targetModel: 'deepseek-r1',
        compareMode: true,
        targetModelB: '',
        userPrompt: 'hello',
      })
    ).toBe('请选择或填写用于对比的模型 B')
    expect(
      validatePlaygroundRun({
        orgId: 'org-1',
        scopeLabel: '组织',
        apiKey: 'sk_live_test',
        targetModel: 'deepseek-r1',
        compareMode: true,
        targetModelB: 'gpt-4o',
        userPrompt: 'hello',
      })
    ).toBeNull()
  })
})
