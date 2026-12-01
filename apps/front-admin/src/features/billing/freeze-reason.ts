import { type Wallet } from '@/api/finance'

const labels: Record<string, string> = {
  MANUAL: '已人工冻结',
  EVIDENCE_CONFLICT: '存在争议',
  DEBT_EXCEEDS_CREDIT_LIMIT: '欠款超过信用额度',
  CREDIT_LIMIT_EXCEEDED: '欠款和信用预占合计超过信用额度',
}

export function freezeReasonLabel(reason: string) {
  return labels[reason] ?? reason
}

export function walletRestrictions({
  manual_frozen,
  evidence_disputed,
  freeze_reason,
}: Pick<Wallet, 'manual_frozen' | 'evidence_disputed' | 'freeze_reason'>) {
  const reasons = [
    ...(manual_frozen ? ['MANUAL'] : []),
    ...(evidence_disputed ? ['EVIDENCE_CONFLICT'] : []),
    ...(freeze_reason ? [freeze_reason] : []),
  ]
  return [...new Set(reasons)].map(freezeReasonLabel)
}
