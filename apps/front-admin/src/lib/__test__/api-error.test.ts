import { AxiosError, type AxiosResponse } from 'axios'
import { describe, expect, it } from 'vitest'
import { describeError } from '../api-error'

function httpError(status: number, data: unknown) {
  return new AxiosError('failed', undefined, undefined, null, {
    status,
    data,
  } as AxiosResponse)
}

describe('describeError', () => {
  it('treats a missing response as an unknown outcome', () => {
    expect(describeError(new AxiosError('offline'))).toMatchObject({
      status: null,
      outcomeUnknown: true,
    })
  })

  it.each([
    [409, false],
    [422, false],
    [500, true],
    [503, true],
  ])('reports HTTP %i with outcomeUnknown=%s', (status, outcomeUnknown) => {
    const error = httpError(status, {
      error: { code: 'some_code', message: 'details' },
    })

    expect(describeError(error)).toEqual({
      status,
      code: 'some_code',
      message: 'details',
      outcomeUnknown,
    })
  })

  it('does not warn about an unknown outcome when mail is rejected before any write', () => {
    const error = httpError(503, {
      error: { code: 'mail_unavailable', message: 'not configured' },
    })

    expect(describeError(error).outcomeUnknown).toBe(false)
  })

  it('falls back to the status when a proxy returns HTML', () => {
    expect(describeError(httpError(502, '<html></html>'))).toMatchObject({
      code: null,
      message: '请求失败（HTTP 502）',
      outcomeUnknown: true,
    })
  })
})
