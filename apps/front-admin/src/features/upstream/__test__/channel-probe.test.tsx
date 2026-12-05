import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

beforeEach(() => {
  adminServer.reset()
  useAuthStore.getState().setSession(testSession)
})

it.each([
  { method: 'GET', status: 404, title: '上游可达' },
  { method: 'GET', status: 405, title: '上游可达' },
  { method: 'POST', status: 404, title: '渠道存在异常' },
  { method: 'GET', status: 200, title: '渠道检查通过' },
])(
  'symptom: the probe dialog conflates $method HTTP $status with a different result',
  async ({ method, status, title }) => {
    const channelId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    const channelName = 'DeepSeek Anthropic'
    adminServer.on('GET /channels', () => ({
      body: {
        items: [
          {
            id: channelId,
            accountId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
            name: channelName,
            kind: 'deepseek',
            baseUrl: 'https://api.deepseek.com/anthropic',
            rpm: 60,
            concurrency: 4,
            enabled: true,
            syncStatus: 'SYNCED',
          },
        ],
        limit: 20,
        offset: 0,
      },
    }))
    adminServer.on('GET /upstream-accounts', () => ({ body: { items: [] } }))
    adminServer.on('GET /channels/health', () => ({ body: { channels: [] } }))
    const endpoint = `POST /channels/${channelId}/test`
    adminServer.on(endpoint, ({ body }) => {
      const modelProvided =
        !!body &&
        typeof body === 'object' &&
        'upstream_model' in body &&
        body.upstream_model === 'deepseek-chat'
      const httpStatus = method === 'POST' && !modelProvided ? 200 : status
      return {
        body: {
          channel_id: channelId,
          channel_name: channelName,
          enabled: true,
          sync_status: 'SYNCED',
          mode: 'live',
          ok: httpStatus === 200,
          health: null,
          probe: {
            ok: httpStatus === 200,
            reachable: true,
            http_status: httpStatus,
            probe_method: modelProvided ? 'POST' : 'GET',
            probe_path: modelProvided ? '/anthropic/v1/messages' : '/models',
          },
          preview: {},
        },
      }
    })

    const { screen } = await renderApp('/channels')
    await userEvent.click(screen.getByRole('button', { name: '更多操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '测试连接' }))
    const dialog = screen.getByRole('dialog')
    const alert = dialog.getByRole('alert')
    if (method === 'POST') {
      await expect.element(alert).toHaveTextContent('渠道检查通过')
      await userEvent.fill(
        dialog.getByLabelText('上游探测模型（选填）'),
        'deepseek-chat'
      )
      await userEvent.click(dialog.getByRole('button', { name: '重新探测' }))
    }
    await expect.element(alert).toHaveTextContent(title)
    await expect.element(alert).toHaveTextContent(`探测 HTTP ${status}`)
  }
)
