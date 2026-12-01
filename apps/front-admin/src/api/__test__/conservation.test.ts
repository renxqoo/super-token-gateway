import { adminServer, errorReply } from '@/test-utils/admin-server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { financeApi } from '../finance'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

const endpoint = 'GET /finance/conservation'

describe('conservation audit', () => {
  beforeEach(() => adminServer.reset())

  it('returns the failed audit that the server sends with HTTP 500', async () => {
    const audit = { ok: false, unbalanced_journals: 2 }
    adminServer.on(endpoint, () => ({ status: 500, body: audit }))

    await expect(financeApi.getConservation()).resolves.toEqual(audit)
  })

  it.each([
    ['an HTTP 500 error', errorReply(500, 'internal_error')],
    ['an HTTP 503 error', errorReply(503, 'unavailable')],
  ])('still fails for %s', async (_label, reply) => {
    adminServer.on(endpoint, () => reply)

    await expect(financeApi.getConservation()).rejects.toThrow()
  })
})
