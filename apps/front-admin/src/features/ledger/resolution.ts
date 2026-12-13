import { type Hold, type SupplierHold } from '@/api/finance'

export function canResolveRequest(hold: Hold) {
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
