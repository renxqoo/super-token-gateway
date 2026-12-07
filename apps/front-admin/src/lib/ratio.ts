import { z } from 'zod'
import {
  formatDecimalRational,
  formatRational,
  isPosIntString,
  reduceRational,
  type Rational,
} from '@gateway/kernel'

const decimalPattern = /^(\d{1,40})(?:\.(\d{1,128}))?$/
const fractionPattern = /^(\d{1,40})\s*\/\s*([1-9]\d{0,37})$/

const percentFormat = { scale: 100n, suffix: '%', label: '百分比' }
const rateFormat = { scale: 1n, suffix: '', label: '汇率' }

function describeRatio(
  numerator: unknown,
  denominator: unknown,
  factor: bigint
) {
  if (!isPosIntString(numerator) || !isPosIntString(denominator)) return null

  const ratio = reduceRational(BigInt(numerator) * factor, BigInt(denominator))
  const exact = formatDecimalRational(ratio)
  if (!exact.includes('/')) return { value: exact, approximate: false }

  const places = Math.max(
    6,
    ratio.denominator.toString().length - ratio.numerator.toString().length + 6
  )
  const scale = 10n ** BigInt(places)
  const scaled = (ratio.numerator * scale) / ratio.denominator
  return {
    value: formatDecimalRational(reduceRational(scaled, scale)),
    approximate: true,
  }
}

function formatRatio(
  numerator: string | null,
  denominator: string | null,
  format: typeof percentFormat
): string {
  const ratio = describeRatio(numerator, denominator, format.scale)
  if (!ratio) return '—'
  return `${ratio.approximate ? '≈' : ''}${ratio.value}${format.suffix}`
}

export function formatRatioPercent(
  numerator: string | null,
  denominator: string | null
): string {
  return formatRatio(numerator, denominator, percentFormat)
}

export function formatFxRate(numerator: string, denominator: string): string {
  return formatRatio(numerator, denominator, rateFormat)
}

function parseRatio(value: string) {
  const exact = fractionPattern.exec(value)
  if (exact) {
    const [, numerator, denominator] = exact
    return {
      numerator: BigInt(numerator),
      denominator: BigInt(denominator),
    }
  }

  const decimal = decimalPattern.exec(value)
  if (!decimal) return null
  const [, whole, fractionalPart = ''] = decimal
  const integerPart = whole.replace(/^0+(?=\d)/, '')
  const fraction = fractionalPart.replace(/0+$/, '')
  return {
    normalized: fraction ? `${integerPart}.${fraction}` : integerPart,
    numerator: BigInt(integerPart + fraction),
    denominator: 10n ** BigInt(fraction.length),
  }
}

function ratioInput(
  maxDigits: number,
  format: typeof percentFormat,
  original?: Rational
) {
  const displayed = describeRatio(
    original?.numerator,
    original?.denominator,
    format.scale
  )
  const defaultValue = displayed?.value ?? ''
  const schema = z
    .string()
    .trim()
    .transform((value, ctx): Rational => {
      const input =
        format.suffix && value.endsWith(format.suffix)
          ? value.slice(0, -format.suffix.length).trimEnd()
          : value
      const parsed = parseRatio(input)
      if (!parsed || parsed.numerator === 0n) {
        ctx.addIssue({
          code: 'custom',
          message: `请输入大于 0 的${format.label}`,
        })
        return z.NEVER
      }

      const ratio =
        original && parsed.normalized === defaultValue
          ? original
          : formatRational({
              numerator: parsed.numerator,
              denominator: parsed.denominator * format.scale,
            })
      if (
        Math.max(ratio.numerator.length, ratio.denominator.length) > maxDigits
      ) {
        ctx.addIssue({
          code: 'custom',
          message: `${format.label}超出支持的数值范围或精度`,
        })
        return z.NEVER
      }
      return ratio
    })
  return {
    defaultValue,
    approximate: displayed?.approximate ?? false,
    schema,
  }
}

export function ratioPercentInput(maxDigits: number, original?: Rational) {
  return ratioInput(maxDigits, percentFormat, original)
}

export const fxRateSchema = ratioInput(38, rateFormat).schema
