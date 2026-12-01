import { AxiosError, AxiosHeaders } from 'axios'
import { describe, expect, it, vi } from 'vitest'
import { submitRelease } from '../submit-release'

function rejected(status: number) {
  const config = { headers: new AxiosHeaders() }
  return new AxiosError('failed', 'ERR_BAD_RESPONSE', config, null, {
    status,
    statusText: '',
    headers: {},
    config,
    data: { error: { code: 'failed', message: 'failed' } },
  })
}

describe('submitRelease', () => {
  it('tracks an accepted release', async () => {
    const track = vi.fn()

    await expect(submitRelease(async () => 'accepted', track)).resolves.toBe(
      'accepted'
    )
    expect(track).toHaveBeenCalledOnce()
  })

  it.each([
    ['a network failure', new AxiosError('offline', 'ERR_NETWORK')],
    ['a gateway timeout', rejected(504)],
  ])('tracks and reports a release after %s', async (_, error) => {
    const track = vi.fn()

    await expect(
      submitRelease(() => Promise.reject(error), track)
    ).rejects.toBe(error)
    expect(track).toHaveBeenCalledOnce()
  })

  it('does not track a release that the server rejected', async () => {
    const track = vi.fn()
    const error = rejected(409)

    await expect(
      submitRelease(() => Promise.reject(error), track)
    ).rejects.toBe(error)
    expect(track).not.toHaveBeenCalled()
  })
})
