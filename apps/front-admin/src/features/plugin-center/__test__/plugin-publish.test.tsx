import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { type PluginReleaseInput } from '@/api/plugins'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

const pluginId = '55555555-5555-4555-8555-555555555555'

describe('publishing plugin changes', () => {
  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
    adminServer.on('GET /plugins', () => ({
      body: {
        items: [
          {
            id: pluginId,
            name: 'custom-policy',
            version: '1',
            capability: 'CONTENT',
            enabled: false,
            builtin: false,
          },
        ],
      },
    }))
    adminServer.on('GET /models/onboarding', () => ({
      body: { config_epoch: 7 },
    }))
    adminServer.on('POST /plugin-releases/validate', () => ({
      body: { changes: [] },
    }))
    adminServer.on('POST /plugin-releases', ({ body }) => ({
      body: {
        id: (body as PluginReleaseInput).id,
        config_epoch: 8,
        nodes: [],
        changes: [],
        channel_bindings: [],
      },
    }))
  })

  it('publishes exactly what was validated and asks again for the next draft', async () => {
    const { screen } = await renderApp('/plugin-releases')
    await userEvent.click(screen.getByLabelText('插件版本'))
    await userEvent.click(screen.getByRole('option', { name: /custom-policy/ }))
    const validate = screen.getByRole('button', { name: '校验发布' })
    const publish = screen.getByRole('button', { name: '发布', exact: true })
    const confirm = screen.getByRole('button', { name: '确认发布' })

    await userEvent.click(validate)
    await userEvent.click(publish)
    await userEvent.click(confirm)
    await expect
      .element(screen.getByText('最近一次操作结果'))
      .toBeInTheDocument()

    const [validated] = adminServer.requestsTo('POST /plugin-releases/validate')
    const published = adminServer.requestsTo('POST /plugin-releases')
    expect(published).toHaveLength(1)
    expect(published[0].body).toEqual(validated.body)
    expect(validated.body).toMatchObject({
      expected_epoch: 7,
      targets: [{ plugin_id: pluginId }],
    })

    await userEvent.click(validate)
    await expect.element(publish).toBeInTheDocument()
    await expect.element(confirm).not.toBeInTheDocument()
  })
})
