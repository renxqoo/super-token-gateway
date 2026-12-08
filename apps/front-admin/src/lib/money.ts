import {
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
