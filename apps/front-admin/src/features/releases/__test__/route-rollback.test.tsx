import { adminServer, errorReply, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

const release = '11111111-1111-4111-8111-111111111111'
const releasePath = `/models/demo/route-releases/${release}`
const rollbackEndpoint = `POST ${releasePath}/rollback`

const committed = (id: string) => ({
  body: {
    id,
    model_name: 'demo',
    config_epoch: 7,
    local_applied_epoch: 7,
    nodes: [],
    changes: [],
    rollback_of: null,
  },
})

async function submitRollback() {
  const app = await renderApp(`/route-releases?model=demo&release=${release}`)
  await userEvent.click(
    app.screen.getByRole('button', { name: '回滚此次发布' })
  )
  await userEvent.click(app.screen.getByRole('button', { name: '确认回滚' }))
  return app
}

describe('route release rollback', () => {
  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
    adminServer.on('GET /models/onboarding', () => ({
      body: { config_epoch: 7 },
    }))
    adminServer.on('GET /models/demo/routing', () => ({
      body: { config_epoch: 7, routes: [] },
    }))
    adminServer.on(`GET ${releasePath}`, () => committed(release))
  })

  it('keeps the warning and retries the same request when the outcome is unknown', async () => {
    adminServer.on(rollbackEndpoint, () => 'network-error')
    const { screen } = await submitRollback()

    await expect
      .element(screen.getByText('无法连接到服务器'))
      .toBeInTheDocument()

    adminServer.on('GET /models/onboarding', () => ({
      body: { config_epoch: 9 },
    }))
    adminServer.on(rollbackEndpoint, ({ body }) =>
      committed((body as { id: string }).id)
    )
    await userEvent.click(screen.getByRole('button', { name: '确认回滚' }))
    await expect
      .element(screen.getByRole('button', { name: '确认回滚' }))
      .not.toBeInTheDocument()

    const [first, second] = adminServer.requestsTo(rollbackEndpoint)
    expect(first.body).toMatchObject({ expected_epoch: 7 })
    expect(second.body).toEqual(first.body)
  })

  it('uses a new request after the server definitely rejects the rollback', async () => {
    adminServer.on(rollbackEndpoint, () => errorReply(409, 'epoch_conflict'))
    const { screen, router } = await submitRollback()

    await expect
      .element(screen.getByText('epoch_conflict').first())
      .toBeVisible()
    expect(router.state.location.search).toMatchObject({ release })

    adminServer.on('GET /models/onboarding', () => ({
      body: { config_epoch: 9 },
    }))
    adminServer.on(rollbackEndpoint, ({ body }) =>
      committed((body as { id: string }).id)
    )
    await userEvent.click(screen.getByRole('button', { name: '确认回滚' }))
    await expect
      .element(screen.getByRole('button', { name: '确认回滚' }))
      .not.toBeInTheDocument()

    const [first, second] = adminServer.requestsTo(rollbackEndpoint)
    expect(second.body).toMatchObject({ expected_epoch: 9 })
    expect((second.body as { id: string }).id).not.toBe(
      (first.body as { id: string }).id
    )
    expect(router.state.location.search).toMatchObject({
      release: (second.body as { id: string }).id,
    })
  })
})
