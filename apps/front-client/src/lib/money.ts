import {
  AMOUNT_DECIMALS,
  formatAtomsToDecimal,
  parseDecimalToAtoms,
  SERVICE_POINTS,
} from '@gateway/kernel'

export function billingUnitLabel(unit: string) {
  return unit === SERVICE_POINTS ? '积分' : unit
}

export function formatMinorPrice(
  minor: string,
  currency: string,
  digits: number
) {
  const padded = minor.padStart(digits + 1, '0')
  const decimal = digits
    ? `${padded.slice(0, -digits)}.${padded.slice(-digits)}`
    : padded
  return `${currency} ${groupThousands(decimal)}`
}

export function parseMinorPrice(value: string, digits: number) {
  const match = /^(\d{1,13})(?:\.(\d+))?$/.exec(value.trim())
  if (!match || (match[2] ?? '').length > digits) return null
  const fraction = (match[2] ?? '').padEnd(digits, '0')
  const minor =
    BigInt(match[1]!) * 10n ** BigInt(digits) + BigInt(fraction || '0')
  return minor > 0n ? minor.toString() : null
}

export function pointsForMinor(
  digits: number,
  minor: string,
  anchor: { points_numerator: string; points_denominator: string }
) {
  const scale = 10n ** BigInt(AMOUNT_DECIMALS - digits)
  return (
    (BigInt(minor) * scale * BigInt(anchor.points_numerator)) /
    BigInt(anchor.points_denominator)
  ).toString()
}

type AmountRule = { allowZero?: boolean; allowNegative?: boolean }

const atomsPattern = /^-?(0|[1-9][0-9]*)$/

function groupThousands(decimal: string) {
  const negative = decimal.startsWith('-')
  const [integer, fraction] = (negative ? decimal.slice(1) : decimal).split('.')
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${negative ? '-' : ''}${grouped}${fraction ? `.${fraction}` : ''}`
}

export function atomsToDecimal(atoms: string) {
  return formatAtomsToDecimal(atoms, { trimTrailingZeros: true })
}

export function formatAtoms(atoms: string | null | undefined) {
  if (atoms === null || atoms === undefined || !atomsPattern.test(atoms))
    return '—'
  return groupThousands(
    formatAtomsToDecimal(atoms, { trimTrailingZeros: true, minDecimals: 2 })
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
