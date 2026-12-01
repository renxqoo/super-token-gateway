import { type Hold, type SupplierHold } from '@/api/finance'

export function canResolveRequest(hold: Hold) {
  return hold.state === 'HELD' || hold.state === 'UNKNOWN'
}

export function canResolveAttempt(hold: Hold, attempt: SupplierHold) {
  return (
    attempt.state === 'UNKNOWN' &&
    hold.state !== 'HELD' &&
    hold.supplierLeaseId === null
  )
}
