import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

const plugin = {
  id: '55555555-5555-4555-8555-555555555555',
  name: 'custom-policy',
  version: '1',
  capability: 'CONTENT',
  kind: 'WEBHOOK',
  digest: 'digest',
  enabled: true,
  builtin: false,
  manifest: {},
  webhook_config: null,
  provider_config: null,
  signature: null,
  signing_key_id: null,
  created_at: new Date(2026, 4, 6, 7, 8, 9).toISOString(),
}

describe('PluginsPage', () => {
  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
  })

  it('shows no registration time for bundled plugins that report the Unix epoch', async () => {
    adminServer.on('GET /plugins', () => ({
      body: {
        items: [
          plugin,
          {
            ...plugin,
            id: '66666666-6666-4666-8666-666666666666',
            name: 'bundled-provider',
            builtin: true,
            created_at: '1970-01-01 00:00:00.000+00',
          },
        ],
      },
    }))
    const { screen } = await renderApp('/plugin-center')

    await expect
      .element(screen.getByRole('row', { name: /custom-policy/ }))
      .toHaveTextContent('2026-05-06 07:08:09')
    const bundled = screen.getByRole('row', { name: /bundled-provider/ })
    await expect.element(bundled).toHaveTextContent('—')
    await expect.element(bundled).not.toHaveTextContent('1970')
  })
})
