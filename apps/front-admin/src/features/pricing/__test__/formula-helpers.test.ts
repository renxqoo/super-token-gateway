import { compileFormulaSpec } from '@gateway/kernel'
import { describe, expect, it } from 'vitest'
import {
  buildFormulaSpecFromForm,
  convertSimpleValuesToFormula,
  FORMULA_RECIPES,
  FORMULA_VARIABLE_GROUPS,
  nextFormulaRowId,
} from '../pricing-formula-helpers'
import { buildFormulaAiPrompt } from '../pricing-formula-prompt'

describe('Formula UI recipes, variable chips, cliff converter & AI prompt helper', () => {
  it('compiles every built-in FORMULA_RECIPES entry with @gateway/kernel compileFormulaSpec', () => {
    expect(FORMULA_RECIPES.length).toBeGreaterThanOrEqual(6)
    for (const recipe of FORMULA_RECIPES) {
      const spec = buildFormulaSpecFromForm({
        expr: recipe.expr,
        reserveExpr: '',
        asyncCalibrate: Boolean(recipe.asyncCalibrate),
        displayPrompt: '',
        displayCompletion: '',
        displayUnitLabel: '',
        customExtractors: (recipe.customExtractors ?? []).map((ext) => ({
          ...ext,
          id: nextFormulaRowId('ext'),
        })),
      })
      expect(() => compileFormulaSpec(spec, 'CUSTOMER')).not.toThrow()
    }
  })

  it('never advertises unsupported functions or unprefixed request metrics in variable chips', () => {
    const allTokens = FORMULA_VARIABLE_GROUPS.flatMap((g) =>
      g.items.map((item) => item.token)
    )
    expect(allTokens).not.toContain('megapixels')
    expect(allTokens).not.toContain('steps')
    expect(allTokens).not.toContain('documents')
    expect(allTokens).not.toContain('fps')
    expect(allTokens.some((t) => t.startsWith('tier('))).toBe(false)
    expect(allTokens.some((t) => t.startsWith('progressive('))).toBe(false)
    expect(allTokens).toContain('req.megapixels')
    expect(allTokens).toContain('req.steps')
    expect(allTokens).toContain('req.documents')
    expect(allTokens).toContain('req.fps')
    expect(allTokens.some((t) => t.startsWith('in('))).toBe(true)
  })

  it('converts multi-tier cliff, image matrix, and video quantizer simple forms into valid compilable DSL', () => {
    const cliffFormula = convertSimpleValuesToFormula({
      operation: 'chat',
      textFields: {
        textInput: '',
        textOutput: '',
        textCacheRead: '',
        textCacheWrite5m: '',
        textCacheWrite1h: '',
        textReasoning: '',
        searchUnitRate: '',
        minCharge: '0.001',
        maxCharge: '',
      },
      extraRates: [{ id: 'e1', dimension: 'web_search_calls', rate: '0.01' }],
      cliffEnabled: true,
      cliffRows: [
        {
          id: 'c1',
          minDriver: '0',
          input: '1.5',
          output: '6',
          cacheRead: '0.3',
          reasoning: '',
        },
        {
          id: 'c2',
          minDriver: '128000',
          input: '3.0',
          output: '12',
          cacheRead: '0.6',
          reasoning: '',
        },
        {
          id: 'c3',
          minDriver: '256000',
          input: '5.0',
          output: '20',
          cacheRead: '1.0',
          reasoning: '',
        },
      ],
      imageBillingMode: 'per_image',
      imageBaseRate: '',
      imageInputTokenRate: '',
      imageOutputTokenRate: '',
      imageMatrix: [],
      mediaDim: 'video_seconds',
      mediaBaseRate: '',
      quantizerMinUnits: '',
      quantizerStep: '',
      mediaMatrix: [],
    })
    expect(cliffFormula.expr).not.toContain('tier(')
    expect(cliffFormula.expr).toContain('if(input_tokens >= 256000, 5.0')
    expect(() =>
      compileFormulaSpec(buildFormulaSpecFromForm(cliffFormula), 'CUSTOMER')
    ).not.toThrow()

    const videoFormula = convertSimpleValuesToFormula({
      operation: 'videos',
      textFields: {
        textInput: '',
        textOutput: '',
        textCacheRead: '',
        textCacheWrite5m: '',
        textCacheWrite1h: '',
        textReasoning: '',
        searchUnitRate: '',
        minCharge: '',
        maxCharge: '',
      },
      cliffEnabled: false,
      cliffRows: [],
      imageBillingMode: 'per_image',
      imageBaseRate: '',
      imageInputTokenRate: '',
      imageOutputTokenRate: '',
      imageMatrix: [],
      mediaDim: 'video_seconds',
      mediaBaseRate: '0.08',
      quantizerMinUnits: '5',
      quantizerStep: '5',
      mediaMatrix: [
        {
          id: 'm1',
          resolution: '1080p',
          hasAudio: 'true',
          aspectRatio: '',
          voice: '',
          rate: '0.20',
        },
      ],
    })
    expect(() =>
      compileFormulaSpec(buildFormulaSpecFromForm(videoFormula), 'CUSTOMER')
    ).not.toThrow()
  })

  it('symptom: convertSimpleValuesToFormula emits inverted quantizer order, double-counts reasoning_tokens, and ignores cliff driver and reasoning_rate', () => {
    const quantizedVideo = convertSimpleValuesToFormula({
      operation: 'videos',
      textFields: {
        textInput: '',
        textOutput: '',
        textCacheRead: '',
        textCacheWrite5m: '',
        textCacheWrite1h: '',
        textReasoning: '',
        searchUnitRate: '',
        minCharge: '',
        maxCharge: '',
      },
      cliffEnabled: false,
      cliffRows: [],
      imageBillingMode: 'per_image',
      imageBaseRate: '',
      imageInputTokenRate: '',
      imageOutputTokenRate: '',
      imageMatrix: [],
      mediaDim: 'video_seconds',
      mediaBaseRate: '0.10',
      quantizerMinUnits: '7',
      quantizerStep: '5',
      mediaMatrix: [],
    })
    expect(quantizedVideo.expr).toBe(
      'ceil_step(max(7, video_seconds), 5) * 0.10'
    )
    expect(() =>
      compileFormulaSpec(buildFormulaSpecFromForm(quantizedVideo), 'CUSTOMER')
    ).not.toThrow()

    const reasoningFlat = convertSimpleValuesToFormula({
      operation: 'chat',
      textFields: {
        textInput: '2',
        textOutput: '8',
        textCacheRead: '',
        textCacheWrite5m: '',
        textCacheWrite1h: '',
        textReasoning: '16',
        searchUnitRate: '',
        minCharge: '',
        maxCharge: '',
      },
      cliffEnabled: false,
      cliffRows: [],
      imageBillingMode: 'per_image',
      imageBaseRate: '',
      imageInputTokenRate: '',
      imageOutputTokenRate: '',
      imageMatrix: [],
      mediaDim: 'video_seconds',
      mediaBaseRate: '',
      quantizerMinUnits: '',
      quantizerStep: '',
      mediaMatrix: [],
    })
    expect(reasoningFlat.expr).toBe(
      'input_tokens / 1e6 * 2 + max(0, output_tokens - reasoning_tokens) / 1e6 * 8 + reasoning_tokens / 1e6 * 16'
    )
    expect(() =>
      compileFormulaSpec(buildFormulaSpecFromForm(reasoningFlat), 'CUSTOMER')
    ).not.toThrow()

    const cliffWithDriverAndReasoning = convertSimpleValuesToFormula({
      operation: 'chat',
      textFields: {
        textInput: '',
        textOutput: '',
        textCacheRead: '',
        textCacheWrite5m: '',
        textCacheWrite1h: '',
        textReasoning: '',
        searchUnitRate: '',
        minCharge: '',
        maxCharge: '',
      },
      cliffEnabled: true,
      cliffDriver: ['input_tokens', 'cached_input_tokens'],
      cliffRows: [
        {
          id: 'c1',
          minDriver: '0',
          input: '1.5',
          output: '6',
          cacheRead: '0.3',
          reasoning: '10',
        },
        {
          id: 'c2',
          minDriver: '128000',
          input: '3.0',
          output: '12',
          cacheRead: '0.6',
          reasoning: '20',
        },
      ],
      imageBillingMode: 'per_image',
      imageBaseRate: '',
      imageInputTokenRate: '',
      imageOutputTokenRate: '',
      imageMatrix: [],
      mediaDim: 'video_seconds',
      mediaBaseRate: '',
      quantizerMinUnits: '',
      quantizerStep: '',
      mediaMatrix: [],
    })
    expect(cliffWithDriverAndReasoning.expr).toContain(
      'if((input_tokens + cached_input_tokens) >= 128000, 3.0, 1.5)'
    )
    expect(cliffWithDriverAndReasoning.expr).toContain(
      'max(0, output_tokens - reasoning_tokens) / 1e6 * if((input_tokens + cached_input_tokens) >= 128000, 12, 6)'
    )
    expect(cliffWithDriverAndReasoning.expr).toContain(
      'reasoning_tokens / 1e6 * if((input_tokens + cached_input_tokens) >= 128000, 20, 10)'
    )
    expect(() =>
      compileFormulaSpec(
        buildFormulaSpecFromForm(cliffWithDriverAndReasoning),
        'CUSTOMER'
      )
    ).not.toThrow()
  })

  it('builds AI prompt containing DSL rules, req.* prefix, and user requirement', () => {
    const prompt = buildFormulaAiPrompt({
      operation: 'images',
      side: 'CUSTOMER',
      currency: 'CNY',
      symbol: '¥',
      requirement: '每百万像素 0.05 元，HD 画质翻倍',
    })
    expect(prompt).toContain('req.megapixels')
    expect(prompt).toContain('ceil_step')
    expect(prompt).toContain('不要使用 `tier()`')
    expect(prompt).toContain('每百万像素 0.05 元，HD 画质翻倍')
  })
})
