import type { TransferBalance } from '@gateway/contracts/wallet-transfers'
import { decimalToAtoms, isValidAmount } from '@/lib/money'

export function transferPreview(
  amount: string,
  source?: TransferBalance,
  target?: TransferBalance
) {
  if (!source || !target) return { error: '' }
  if (source.currency !== target.currency) return { error: '仅支持同币种划转' }
  if (source.blocked || target.blocked)
    return { error: '钱包已冻结或有未清欠款，无法划转' }
  if (!amount) return { error: '' }
  if (!isValidAmount(amount)) return { error: '请输入正数，最多 18 位小数' }
  const atoms = BigInt(decimalToAtoms(amount))
  if (atoms > BigInt(source.transferable_atoms))
    return { error: '金额超过可划转余额' }
  return {
    error: '',
    sourceAfter: (BigInt(source.available_atoms) - atoms).toString(),
    targetAfter: (BigInt(target.available_atoms) + atoms).toString(),
  }
}
