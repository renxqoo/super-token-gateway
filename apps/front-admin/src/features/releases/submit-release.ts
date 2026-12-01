import { describeError } from '@/lib/api-error'

export async function submitRelease<T>(
  send: () => Promise<T>,
  track: () => void
) {
  try {
    const result = await send()
    track()
    return result
  } catch (error) {
    if (describeError(error).outcomeUnknown) track()
    throw error
  }
}
