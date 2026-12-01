import { describeError } from '@/lib/api-error'
import { createUuid } from '@/lib/uuid'

type RollbackBody = { id: string; expected_epoch: number }
type LoadEpoch = () => Promise<{ config_epoch: number }>

export function createRollbackRequest(loadEpoch: LoadEpoch) {
  let body: RollbackBody | null = null

  function reset() {
    body = null
  }

  async function send<T>(submit: (body: RollbackBody) => Promise<T>) {
    body ??= {
      id: createUuid(),
      expected_epoch: (await loadEpoch()).config_epoch,
    }
    try {
      const result = await submit(body)
      reset()
      return result
    } catch (error) {
      if (!describeError(error).outcomeUnknown) reset()
      throw error
    }
  }

  return { send, reset }
}
