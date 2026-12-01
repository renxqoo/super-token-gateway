import { createUuid } from '@/lib/uuid'

export function createReference(prefix: string) {
  return `${prefix}-${createUuid()}`
}
