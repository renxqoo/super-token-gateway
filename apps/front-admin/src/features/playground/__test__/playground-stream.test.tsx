import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

it('symptom: enabling Gemini streaming sends a non-streaming request', async () => {
  adminServer.reset()
  useAuthStore.getState().setSession(testSession)
  const nativeFetch = globalThis.fetch
  const stub = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async (input, init) => {
      if (input !== '/admin/v1/playground/completions')
        return nativeFetch(input, init)
      const body = JSON.parse(String(init?.body))
      const chunk = {
        candidates: [
          { content: { parts: [{ text: 'Gemini streamed reply' }] } },
        ],
      }
      if (body.stream !== true || body.body.stream !== undefined)
        return Response.json(chunk)
      return new Response(
        `data: ${JSON.stringify(chunk)}\n\ndata: {"candidates":[{"finishReason":"STOP"}]}\n\n`,
        {
          headers: { 'content-type': 'text/event-stream' },
        }
      )
    })
  try {
    const { screen } = await renderApp('/playground')
    await userEvent.click(screen.getByRole('combobox', { name: '入口协议' }))
    await userEvent.click(screen.getByRole('option', { name: /Google Gemini/ }))
    await userEvent.fill(screen.getByLabelText(/模型名称/), 'gemini-fixture')
    await userEvent.fill(
      screen.getByLabelText('推理 API Key'),
      'sk_local_admin_test'
    )
    await userEvent.click(screen.getByRole('button', { name: '发送请求' }))
    await expect
      .element(screen.getByText('Gemini streamed reply', { exact: true }), {
        timeout: 2500,
      })
      .toBeVisible()
  } finally {
    stub.mockRestore()
    useAuthStore.getState().clear()
  }
})

it('symptom: admin Playground hides a streamed failure after partial output', async () => {
  adminServer.reset()
  useAuthStore.getState().setSession(testSession)
  const nativeFetch = globalThis.fetch
  const stub = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async (input, init) => {
      if (input !== '/admin/v1/playground/completions')
        return nativeFetch(input, init)
      return new Response(
        'data: {"choices":[{"delta":{"content":"Partial reply"}}]}\n\nevent: error\ndata: {"error":{"code":"upstream_error",\ndata: "message":"Stream failed upstream"}}\n\n',
        { headers: { 'content-type': 'text/event-stream' } }
      )
    })
  try {
    const { screen } = await renderApp('/playground')
    await userEvent.fill(screen.getByLabelText(/模型名称/), 'chat-fixture')
    await userEvent.fill(screen.getByLabelText('推理 API Key'), 'sk_fixture')
    await userEvent.click(screen.getByRole('button', { name: '发送请求' }))
    await expect
      .element(screen.getByText('Stream failed upstream', { exact: true }), {
        timeout: 1500,
      })
      .toBeVisible()
    await expect
      .element(screen.getByText('Partial reply', { exact: true }))
      .toBeVisible()
  } finally {
    stub.mockRestore()
    useAuthStore.getState().clear()
  }
})
