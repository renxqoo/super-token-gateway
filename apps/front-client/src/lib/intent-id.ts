import { createUuid } from './uuid'

export function createIntentSubmitter(
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
  generate: () => string = createUuid
) {
  return async function submitIntent<T extends { pending: boolean }>(
    intent: unknown,
    submit: (id: string) => Promise<T>
  ) {
    const key = `stg:console-intent:${JSON.stringify(intent)}`
    const id = storage.getItem(key) ?? generate()
    storage.setItem(key, id)
    const result = await submit(id)
    if (!result.pending && storage.getItem(key) === id) storage.removeItem(key)
    return result
  }
}
