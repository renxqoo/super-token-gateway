import {
  formatAtomsToDecimal,
  parseDecimalToAtoms,
  SERVICE_POINTS,
} from '@gateway/kernel'

export function billingUnitLabel(unit: string) {
  return unit === SERVICE_POINTS ? '积分' : unit
}

export function lotKindLabel(kind: string, currency?: string | null) {
  if (currency === SERVICE_POINTS) {
    if (kind === 'CASH') return '付费积分'
    if (kind === 'GRANT') return '赠送积分'
  }
  if (kind === 'CASH') return '现金'
  if (kind === 'GRANT') return '赠金'
  return kind
}

export function formatMinorPrice(
  minor: string,
  currency: string,
  digits: number | null
) {
  if (digits === null) return `${minor} ${currency}（最小货币单位）`
  const negative = minor.startsWith('-')
  const padded = (negative ? minor.slice(1) : minor).padStart(digits + 1, '0')
  const decimal = digits
    ? `${padded.slice(0, -digits)}.${padded.slice(-digits)}`
    : padded
  return `${currency} ${groupThousands(`${negative ? '-' : ''}${decimal}`)}`
}

export function minorToMajorDecimal(
  minor: string | null | undefined,
  digits: number | null
) {
  if (!minor) return ''
  if (digits === null || digits <= 0) return minor
  const negative = minor.startsWith('-')
  const raw = negative ? minor.slice(1) : minor
  if (!/^\d+$/.test(raw)) return minor
  const padded = raw.padStart(digits + 1, '0')
  return `${negative ? '-' : ''}${padded.slice(0, -digits)}.${padded.slice(-digits)}`
}

type MinorParseOptions = {
  allowZero?: boolean
  maxMinor?: bigint
}

export type MinorParseResult =
  { ok: true; minor: string } | { ok: false; message: string }

const DEFAULT_MAX_MINOR = 1_000_000_000_000n

export function parseMajorToMinor(
  value: string,
  digits: number | null,
  options: MinorParseOptions = {}
): MinorParseResult {
  const trimmed = value.trim()
  const allowZero = options.allowZero ?? false
  const maxMinor = options.maxMinor ?? DEFAULT_MAX_MINOR
  if (!trimmed) return { ok: false, message: '请填写金额' }
  if (digits === null) {
    if (!/^\d+$/.test(trimmed)) {
      return {
        ok: false,
        message: allowZero
          ? '请填写以最小货币单位计的非负整数'
          : '请填写以最小货币单位计的正整数',
      }
    }
    const parsed = BigInt(trimmed)
    if (!allowZero && parsed <= 0n)
      return { ok: false, message: '金额必须大于 0' }
    if (parsed > maxMinor) return { ok: false, message: '金额超过上限' }
    return { ok: true, minor: parsed.toString() }
  }
  if (digits === 0) {
    if (!/^\d+$/.test(trimmed)) {
      return { ok: false, message: '该币种不支持小数，请填写非负整数' }
    }
    const parsed = BigInt(trimmed)
    if (!allowZero && parsed <= 0n)
      return { ok: false, message: '金额必须大于 0' }
    if (parsed > maxMinor) return { ok: false, message: '金额超过上限' }
    return { ok: true, minor: parsed.toString() }
  }
  if (!/^\d+(?:\.\d+)?$/.test(trimmed)) {
    return { ok: false, message: '请填写有效的非负金额' }
  }
  const [whole, fraction = ''] = trimmed.split('.')
  if (fraction.length > digits) {
    return { ok: false, message: `该币种最多支持 ${digits} 位小数` }
  }
  const parsed = BigInt(`${whole}${fraction.padEnd(digits, '0')}`)
  if (!allowZero && parsed <= 0n)
    return { ok: false, message: '金额必须大于 0' }
  if (parsed > maxMinor) return { ok: false, message: '金额超过上限' }
  return { ok: true, minor: parsed.toString() }
}

export function formatMoneyInputPreview(
  value: string,
  currency: string,
  digits: number | null,
  options: MinorParseOptions = {}
) {
  if (!value.trim() || !currency) return undefined
  const result = parseMajorToMinor(value, digits, options)
  if (!result.ok) return undefined
  if (digits === null)
    return `确认金额：${result.minor} ${currency}（最小货币单位）`
  if (digits === 0)
    return `确认金额：${formatMinorPrice(result.minor, currency, 0)}`
  return `确认金额：${formatMinorPrice(result.minor, currency, digits)}（最小货币单位 ${result.minor}）`
}

type AmountRule = { allowZero?: boolean; allowNegative?: boolean }

const atomsPattern = /^-?(0|[1-9][0-9]*)$/

function groupThousands(decimal: string) {
  const negative = decimal.startsWith('-')
  const [integer, fraction] = (negative ? decimal.slice(1) : decimal).split('.')
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${negative ? '-' : ''}${grouped}${fraction ? `.${fraction}` : ''}`
}

export function atomsToDecimal(atoms: string | bigint) {
  return formatAtomsToDecimal(atoms, { trimTrailingZeros: true })
}

export function formatAtoms(atoms: string | null | undefined) {
  if (atoms === null || atoms === undefined || !atomsPattern.test(atoms))
    return '—'
  return groupThousands(
    formatAtomsToDecimal(atoms, { trimTrailingZeros: true, minDecimals: 2 })
  )
}

export function formatCompactAtoms(
  atoms: string | null | undefined,
  maxDecimals = 4
) {
  if (atoms === null || atoms === undefined || !atomsPattern.test(atoms))
    return '—'
  const full = formatAtomsToDecimal(atoms, {
    trimTrailingZeros: true,
    minDecimals: 2,
  })
  const negative = full.startsWith('-')
  const unsigned = negative ? full.slice(1) : full
  const [integer, fraction = ''] = unsigned.split('.')
  if (fraction.length <= maxDecimals) return groupThousands(full)
  if (integer === '0') {
    const firstNonZero = fraction.search(/[1-9]/)
    if (firstNonZero >= 0) {
      const keep = Math.min(
        fraction.length,
        Math.max(maxDecimals, firstNonZero + 2)
      )
      const trimmed = fraction.slice(0, keep).replace(/0+$/, '')
      return `${negative ? '-' : ''}0.${trimmed.padEnd(2, '0')}`
    }
  }
  const rounded = fraction.slice(0, maxDecimals).replace(/0+$/, '')
  const normalizedFraction = rounded.padEnd(2, '0')
  return groupThousands(
    `${negative ? '-' : ''}${integer}.${normalizedFraction}`
  )
}

export function decimalToAtoms(value: string, rule: AmountRule = {}) {
  return parseDecimalToAtoms(value, rule)
}

export function isValidAmount(value: string, rule: AmountRule = {}) {
  try {
    parseDecimalToAtoms(value, rule)
    return /^-?\d{1,20}(\.\d{1,18})?$/.test(value)
  } catch {
    return false
  }
}

export function isNegativeAtoms(atoms: string) {
  return atoms.startsWith('-')
}

export function atomsShare(atoms: string, maximum: string) {
  const value = BigInt(atoms)
  const limit = BigInt(maximum)
  if (value <= 0n || limit <= 0n) return 0
  return Number((value * 1000n) / limit) / 10
}

export function compareAtoms(left: string, right: string) {
  const difference = BigInt(left) - BigInt(right)
  if (difference === 0n) return 0
  return difference > 0n ? 1 : -1
}
