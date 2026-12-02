import { createUuid } from './uuid'

export function createIntentIds(generate: () => string = createUuid) {
  let current: { fingerprint: string; id: string } | null = null
  return {
    idFor(intent: unknown) {
      const fingerprint = JSON.stringify(intent)
      if (current?.fingerprint !== fingerprint)
        current = { fingerprint, id: generate() }
      return current.id
    },
    reset() {
      current = null
    },
  }
}
