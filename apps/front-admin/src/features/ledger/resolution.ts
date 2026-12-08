import { type Hold, type SupplierHold } from '@/api/finance'

export function canResolveRequest(hold: Hold) {
  return hold.state === 'UNKNOWN'
}

export function canResolveAttempt(hold: Hold, attempt: SupplierHold) {
  return (
    hold.state !== 'HELD' &&
    hold.supplierLeaseId === null &&
    (attempt.state === 'UNKNOWN' ||
      (hold.state === 'UNKNOWN' && attempt.state === 'HELD'))
  )
}
