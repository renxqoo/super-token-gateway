import { createUuid } from './uuid'

export function createIntentSubmitter(
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
  generate: () => string = createUuid
) {
  const pendingKey = (id: string) => `stg:console-pending-intent:${id}`

  function confirm(id: string) {
    const key = storage.getItem(pendingKey(id))
    if (key && storage.getItem(key) === id) storage.removeItem(key)
    storage.removeItem(pendingKey(id))
  }

  function reserve(intent: unknown) {
    const key = `stg:console-intent:${JSON.stringify(intent)}`
    const id = storage.getItem(key) ?? generate()
    storage.setItem(key, id)
    storage.setItem(pendingKey(id), key)
    return id
  }

  async function submit<T extends { pending: boolean }>(
    intent: unknown,
    send: (id: string) => Promise<T>
  ) {
    const id = reserve(intent)
    const result = await send(id)
    if (!result.pending) confirm(id)
    return result
  }

  return { reserve, submit, confirm }
}
