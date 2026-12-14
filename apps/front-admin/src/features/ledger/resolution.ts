import { type Hold, type SupplierHold } from '@/api/finance'

export function decisionSequence(hold: Hold) {
  return hold.deliveryWrite ||
    hold.customerDeadlineAt ||
    hold.supplierHolds?.some(
      (attempt) => attempt.usage_authorization?.conversation_v1
    )
    ? hold.meteringSequence
    : undefined
}

export function canResolveRequest(hold: Hold) {
  if (hold.deliveryConfirmationDueAt) return false
  return (
    hold.state === 'UNKNOWN' ||
    (hold.state === 'SETTLED' &&
      Boolean(hold.deliveryReview && !hold.deliveryReview.decision))
  )
}

export function canResolveAttempt(hold: Hold, attempt: SupplierHold) {
  return (
    hold.state !== 'HELD' &&
    hold.supplierLeaseId === null &&
    (attempt.state === 'UNKNOWN' ||
      (hold.state === 'UNKNOWN' && attempt.state === 'HELD'))
  )
}
