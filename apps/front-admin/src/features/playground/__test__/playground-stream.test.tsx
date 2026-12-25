import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { toast } from 'sonner'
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
  adminServer.on('GET /models', () => ({ body: { items: [] } }))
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
    expect(
      screen.getByRole('combobox', { name: '入口协议' }).query()
    ).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: /Google Gemini/ }))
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
  adminServer.on('GET /models', () => ({ body: { items: [] } }))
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

it('renders the complete inference request ID for copy and diagnosis', async () => {
  adminServer.reset()
  useAuthStore.getState().setSession(testSession)
  adminServer.on('GET /models', () => ({ body: { items: [] } }))
  const id = '01234567-89ab-7000-8000-0123456789ab'
  const original = globalThis.fetch
  const stub = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation((input, init) =>
      input === '/admin/v1/playground/completions'
        ? Promise.resolve(
            Response.json(
              { choices: [{ message: { content: '完成' } }] },
              { headers: { 'x-request-id': id } }
            )
          )
        : original(input, init)
    )
  try {
    const { screen } = await renderApp('/playground')
    await userEvent.fill(screen.getByLabelText(/模型名称/), 'probe')
    await userEvent.fill(screen.getByLabelText('推理 API Key'), 'sk_local')
    await userEvent.click(screen.getByRole('button', { name: '发送请求' }))
    await expect
      .element(screen.getByRole('button', { name: `复制 ${id}` }))
      .toBeVisible()
  } finally {
    stub.mockRestore()
    useAuthStore.getState().clear()
  }
})

it('maintains strict contract parity with POST /admin/v1/playground/completions including headers and 401 session semantics', async () => {
  adminServer.reset()
  useAuthStore.getState().setSession(testSession)
  adminServer.on('GET /models', () => ({ body: { items: [] } }))
  const calls: {
    credentials?: RequestCredentials
    contentType: string | null
    body: Record<string, unknown>
  }[] = []
  let mode: 'ok' | 'upstream401' | 'session401' = 'ok'
  const original = globalThis.fetch
  const stub = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async (input, init) => {
      if (input !== '/admin/v1/playground/completions') {
        return original(input, init)
      }
      const headers = new Headers(init?.headers)
      calls.push({
        credentials: init?.credentials,
        contentType: headers.get('content-type'),
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      })
      if (mode === 'upstream401') {
        return Response.json(
          {
            error: { code: 'invalid_api_key', message: 'Invalid upstream key' },
          },
          { status: 401, headers: { 'x-playground-latency-ms': '18' } }
        )
      }
      if (mode === 'session401') {
        return Response.json(
          { error: { code: 'unauthorized', message: 'Session expired' } },
          { status: 401 }
        )
      }
      return Response.json(
        { choices: [{ message: { content: 'Parity OK' } }] },
        {
          headers: {
            'x-playground-latency-ms': '35',
            'x-request-id': 'req-parity-001',
            'x-gateway-routed-model': 'gpt-4o-mini',
            'x-gateway-cost-decimal': '0.00042',
            'x-gateway-cost-currency': 'USD',
          },
        }
      )
    })
  try {
    const { screen } = await renderApp('/playground')
    await userEvent.click(screen.getByLabelText('启用流式输出（SSE）'))
    await userEvent.fill(screen.getByLabelText(/模型名称/), 'gpt-4o')
    await userEvent.fill(
      screen.getByLabelText('推理 API Key'),
      '  sk_live_admin_parity  '
    )
    await userEvent.click(screen.getByRole('button', { name: '发送请求' }))

    await expect
      .element(screen.getByText('Parity OK', { exact: true }))
      .toBeVisible()
    await expect.element(screen.getByText('路由模型 gpt-4o-mini')).toBeVisible()
    await expect.element(screen.getByText('费用 0.00042 USD')).toBeVisible()
    expect(calls[0]?.credentials).toBe('include')
    expect(calls[0]?.contentType).toBe('application/json')
    expect(Object.keys(calls[0]?.body ?? {}).sort()).toEqual([
      'api_key',
      'body',
      'model',
      'protocol',
      'stream',
    ])
    expect(calls[0]?.body).toMatchObject({
      protocol: 'chat',
      model: 'gpt-4o',
      stream: false,
      api_key: 'sk_live_admin_parity',
    })

    mode = 'upstream401'
    await userEvent.click(screen.getByRole('button', { name: '发送请求' }))
    await expect
      .element(
        screen.getByText('HTTP 401 (invalid_api_key): Invalid upstream key')
      )
      .toBeVisible()
    expect(useAuthStore.getState().session).not.toBeNull()

    mode = 'session401'
    await userEvent.click(screen.getByRole('button', { name: '发送请求' }))
    await vi.waitFor(() => expect(useAuthStore.getState().session).toBeNull())
  } finally {
    stub.mockRestore()
    useAuthStore.getState().clear()
  }
})

it('symptom: generated cURL snippet points to resolved Gateway origin rather than Vite dev port', async () => {
  adminServer.reset()
  useAuthStore.getState().setSession(testSession)
  adminServer.on('GET /models', () => ({ body: { items: [] } }))
  vi.stubEnv('VITE_GATEWAY_ORIGIN', 'http://127.0.0.1:8080')
  const writeText = vi.fn().mockResolvedValue(undefined)
  const originalClipboard = navigator.clipboard
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  })
  try {
    const { screen } = await renderApp('/playground')
    await userEvent.fill(screen.getByLabelText(/模型名称/), 'openai/gpt-4o')
    await userEvent.click(screen.getByRole('button', { name: '复制 cURL' }))
    expect(writeText).toHaveBeenCalledTimes(1)
    const snippet = String(writeText.mock.calls[0]?.[0] ?? '')
    expect(snippet).toContain('http://127.0.0.1:8080/v1/chat/completions')
    expect(snippet).not.toContain(window.location.origin)
  } finally {
    vi.unstubAllEnvs()
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: originalClipboard,
    })
    useAuthStore.getState().clear()
  }
})

it('auto-selects first catalog model in a single Select, toggles custom model input, and renders quick navigation links', async () => {
  adminServer.reset()
  useAuthStore.getState().setSession(testSession)
  adminServer.on('GET /models', () => ({
    body: {
      items: [
        {
          id: '44000000-0000-4000-8000-000000000001',
          public_id: 'openai/gpt-4o-mini',
          display_name: 'GPT-4o Mini',
          provider_family: 'openai',
          capabilities: ['text'],
          context_window: 128000,
          max_output_tokens: 16384,
          enabled: true,
          created_at: '2026-12-20T00:00:00.000Z',
        },
        {
          id: '44000000-0000-4000-8000-000000000002',
          public_id: 'anthropic/claude-3-7-sonnet',
          display_name: 'Claude 3.7 Sonnet',
          provider_family: 'anthropic',
          capabilities: ['text'],
          context_window: 200000,
          max_output_tokens: 8192,
          enabled: true,
          created_at: '2026-12-20T00:00:00.000Z',
        },
      ],
    },
  }))

  try {
    const { screen } = await renderApp('/playground')

    await expect
      .element(screen.getByRole('combobox', { name: '模型名称' }))
      .toHaveTextContent('openai/gpt-4o-mini')
    await expect
      .element(screen.getByRole('link', { name: '前往全局 API Key' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('link', { name: '60秒快速向导' }))
      .toBeVisible()

    await userEvent.click(screen.getByLabelText('自定义模型 ID'))
    await expect
      .element(screen.getByLabelText(/模型名称/))
      .toHaveValue('openai/gpt-4o-mini')
  } finally {
    useAuthStore.getState().clear()
  }
})

it('symptom: playground billing trace link omits request_id and clipboard copy ignores rejection', async () => {
  toast.dismiss()
  adminServer.reset()
  useAuthStore.getState().setSession(testSession)
  adminServer.on('GET /models', () => ({ body: { items: [] } }))
  const reqId = '01234567-89ab-7000-8000-0123456789ef'
  const original = globalThis.fetch
  const stub = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation((input, init) =>
      input === '/admin/v1/playground/completions'
        ? Promise.resolve(
            Response.json(
              { choices: [{ message: { content: 'Trace OK' } }] },
              { headers: { 'x-request-id': reqId } }
            )
          )
        : original(input, init)
    )
  const writeText = vi.fn().mockRejectedValue(new Error('Clipboard denied'))
  const originalClipboard = navigator.clipboard
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  })
  try {
    const { screen } = await renderApp('/playground')
    await userEvent.fill(screen.getByLabelText(/模型名称/), 'probe')
    await userEvent.fill(screen.getByLabelText('推理 API Key'), 'sk_local')
    await userEvent.click(screen.getByRole('button', { name: '发送请求' }))
    const traceLink = screen.getByRole('link', { name: /计费轨迹/ })
    await expect.element(traceLink).toBeVisible()
    await expect
      .element(traceLink)
      .toHaveAttribute('href', `/request-logs?request_id=${reqId}`)

    await userEvent.click(screen.getByRole('button', { name: '复制 cURL' }))
    expect(writeText).toHaveBeenCalledTimes(1)
    await expect
      .element(screen.getByText('复制 cURL 失败，请检查浏览器剪贴板权限'))
      .toBeVisible()
    expect(
      screen.getByText('cURL 命令已复制（已自动脱敏密钥）').query()
    ).toBeNull()
  } finally {
    stub.mockRestore()
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: originalClipboard,
    })
    useAuthStore.getState().clear()
  }
})
