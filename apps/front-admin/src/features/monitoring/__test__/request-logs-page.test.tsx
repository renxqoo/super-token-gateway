import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { type RequestLog } from '@/api/monitoring'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

const failedId = '77777777-7777-4777-8777-777777777777'
const successId = '66666666-6666-4666-8666-666666666666'
const endpoint = 'GET /request-logs'
const error = 'claude-opus-5-5 requires adaptive thinking'

const failed: RequestLog = {
  request_id: failedId,
  client_ip: '2001:db8::20',
  billing_request_id: null,
  billing_account_id: '88888888-8888-4888-8888-888888888888',
  api_key_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  api_key_name: 'test key',
  request_user: {
    id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    display_name: '请求用户甲',
    email: 'caller@example.test',
    source: 'personal_key',
  },
  started_at: '2026-12-02T03:51:44.000Z',
  duration_ms: 2084,
  model: 'claude-opus-5-5',
  operation: 'messages',
  status: 400,
  channel: 'kie-anthropic',
  error_code: 'upstream_client_error',
  error_message: error,
  attempts: [
    {
      id: '99999999-9999-4999-8999-999999999999',
      channel: 'kie-anthropic',
      status: 400,
      error_code: 'adaptive_thinking_required',
      error_message: error,
    },
  ],
}

beforeEach(() => {
  adminServer.reset()
  useAuthStore.getState().setSession(testSession)
})

it('shows the gateway method, path and client in the row without guessing historical paths', async () => {
  const gateway = {
    ...failed,
    operation: 'gateway_http',
    status: 404,
    model: null,
    channel: null,
    client_ip: '127.0.0.1',
    billing_account_id: null,
    request_user: null,
    api_key_id: null,
    api_key_name: null,
    error_code: 'not_found',
    error_message: null,
    attempts: [],
  }
  adminServer.on(endpoint, () => ({
    body: {
      items: [
        {
          ...gateway,
          diagnostics: {
            gateway_http: {
              method: 'GET',
              path: '/favicon.ico',
              client: 'Chrome',
            },
          },
        },
        { ...gateway, request_id: successId },
      ],
      next_cursor: null,
    },
  }))

  const { screen } = await renderApp('/ops/requests')
  const current = screen.getByRole('row').filter({ hasText: failedId })
  await expect.element(current.getByText('GET /favicon.ico')).toBeVisible()
  await expect.element(current.getByText('Chrome')).toBeVisible()
  await expect.element(current.getByText('127.0.0.1')).toBeVisible()
  const historical = screen.getByRole('row').filter({ hasText: successId })
  await expect.element(historical.getByText('gateway_http')).toBeVisible()
  await expect.element(historical.getByText('未记录')).toBeVisible()
  await userEvent.click(current.getByRole('button', { name: failedId }))
  const details = screen.getByRole('dialog', { name: '请求日志详情' })
  await expect.element(details.getByText('/favicon.ico')).toBeVisible()
  await expect.element(details.getByText('Chrome')).toBeVisible()
})

it('shows original client parameters for a pre-dispatch 503 without inventing historical values', async () => {
  adminServer.on(endpoint, () => ({
    body: {
      items: [
        {
          ...failed,
          operation: 'chat',
          status: 503,
          error_code: 'supplier_insufficient_balance',
          error_message: null,
          attempts: [],
          diagnostics: {
            client_transport: 'http',
            client_parameters: {
              temperature: 0,
              'stream_options.include_usage': false,
              max_tokens: 16384,
              stream: true,
            },
          },
        },
        { ...failed, request_id: successId, status: 200 },
      ],
      next_cursor: null,
    },
  }))

  const { screen } = await renderApp('/ops/requests')
  const current = screen.getByRole('row').filter({ hasText: failedId })
  await expect.element(current).toHaveTextContent('max_tokens=16384')
  await expect.element(current).toHaveTextContent('stream=true')
  const historical = screen.getByRole('row').filter({ hasText: successId })
  await expect.element(historical).not.toHaveTextContent('stream=')
  await userEvent.click(current.getByRole('button', { name: failedId }))
  const details = screen.getByRole('dialog', { name: '请求日志详情' })
  const params = details.getByRole('region', { name: '客户端参数' })
  await expect.element(params.getByText('temperature=0')).toBeVisible()
  await expect
    .element(params.getByText('stream_options.include_usage=false'))
    .toBeVisible()
})

it('shows dashes in empty request log cells and preserves a measured zero duration', async () => {
  adminServer.on(endpoint, () => ({
    body: {
      items: [
        {
          ...failed,
          request_user: null,
          api_key_id: null,
          api_key_name: null,
          started_at: '',
          status: null,
          client_ip: null,
          model: null,
          operation: ' ',
          channel: null,
          duration_ms: 0,
          error_code: '',
          error_message: null,
          attempts: [],
        },
        { ...failed, request_id: successId, status: 200, duration_ms: 0 },
      ],
      next_cursor: null,
    },
  }))

  const { screen } = await renderApp('/request-logs')
  const pending = screen.getByRole('row').filter({ hasText: failedId })
  await expect
    .element(pending.getByRole('cell', { name: '—', exact: true }))
    .toHaveLength(10)
  await expect
    .element(
      screen.getByRole('row').filter({ hasText: successId }).getByRole('cell', {
        name: '0 ms',
        exact: true,
      })
    )
    .toBeVisible()
})

it('opens upstream diagnostics for a failed request and appends earlier rows on load more', async () => {
  adminServer.on(endpoint, ({ params }) => {
    if (params.before_request_id === failedId) {
      return {
        body: {
          items: [
            {
              ...failed,
              request_id: successId,
              client_ip: null,
              started_at: '2026-12-02T03:46:18.000Z',
              status: 200,
              request_user: null,
              error_code: null,
              error_message: null,
              attempts: [],
            },
          ],
          next_cursor: null,
        },
      }
    }
    return {
      body: {
        items: [failed],
        next_cursor: {
          before_request_id: failedId,
          before_started_at: failed.started_at,
        },
      },
    }
  })

  const { screen } = await renderApp('/request-logs')
  await expect
    .element(screen.getByRole('cell', { name: '请求用户甲' }))
    .toBeVisible()
  await expect
    .element(screen.getByRole('cell', { name: '2001:db8::20' }))
    .toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: '加载更多' }))
  await expect
    .element(screen.getByRole('cell', { name: 'API Key · test key' }))
    .toBeVisible()
  const requestIds = screen.getByRole('button', {
    name: /^(77777777|66666666)/,
  })
  await expect.element(requestIds.nth(0)).toHaveTextContent(failedId)
  await expect.element(requestIds.nth(1)).toHaveTextContent(successId)

  await userEvent.click(
    screen.getByRole('button', { name: failedId, exact: true })
  )
  const detail = screen.getByRole('dialog', { name: '请求日志详情' })
  const attempts = detail.getByRole('region', { name: '渠道尝试' })
  await expect.element(detail.getByText('2001:db8::20')).toBeVisible()
  await expect
    .element(detail.getByText('请求用户甲', { exact: true }))
    .toBeVisible()
  await expect
    .element(detail.getByText('caller@example.test', { exact: true }))
    .toBeVisible()
  await expect
    .element(detail.getByText(failedId, { exact: true }))
    .toBeVisible()
  await expect.element(attempts.getByText('kie-anthropic')).toBeVisible()
  await expect
    .element(attempts.getByRole('cell', { name: '400' }))
    .toBeVisible()
  await expect.element(attempts.getByText(error)).toBeVisible()
})

it('looks up a pasted request ID through the admin endpoint', async () => {
  adminServer.on(endpoint, ({ params }) => ({
    body: {
      items: params.request_id === failedId ? [failed] : [],
      next_cursor: null,
    },
  }))
  const { screen } = await renderApp('/request-logs')
  await userEvent.fill(screen.getByLabelText('请求 ID'), failedId)
  await userEvent.click(screen.getByRole('button', { name: '查询' }))
  await expect
    .element(screen.getByRole('button', { name: failedId, exact: true }))
    .toBeVisible()
})

it('searches the request logs by user ID and links to the user detail', async () => {
  const userId = failed.request_user!.id
  adminServer.on(endpoint, ({ params }) => ({
    body: {
      items: params.user_id === userId ? [failed] : [],
      next_cursor: null,
    },
  }))
  const { screen, router } = await renderApp('/request-logs')
  await userEvent.fill(screen.getByLabelText('用户 ID'), userId)
  await userEvent.click(screen.getByRole('button', { name: '查询' }))
  await expect
    .element(screen.getByRole('link', { name: userId, exact: true }))
    .toHaveAttribute('href', `/users/${userId}`)
  await userEvent.click(
    screen.getByRole('button', { name: failedId, exact: true })
  )
  const detail = screen.getByRole('dialog', { name: '请求日志详情' })
  await userEvent.click(detail.getByRole('link', { name: '查看用户详情' }))
  await expect
    .poll(() => router.state.location.pathname)
    .toBe(`/users/${userId}`)
})

it('opens diagnostic details for an ingress rejection without a billing ID', async () => {
  adminServer.on(endpoint, () => ({
    body: {
      items: [{ ...failed, channel: null, status: 413, attempts: [] }],
      next_cursor: null,
    },
  }))
  const { screen } = await renderApp('/request-logs')
  await userEvent.click(
    screen.getByRole('button', { name: failedId, exact: true })
  )
  const detail = screen.getByRole('dialog', { name: '请求日志详情' })
  await expect
    .element(detail.getByRole('link', { name: '查看请求诊断' }))
    .toHaveAttribute('href', `/requests/${failedId}`)
})

it('links a replay to its own diagnostics and to the original billing request', async () => {
  adminServer.on(endpoint, () => ({
    body: {
      items: [
        {
          ...failed,
          billing_request_id: successId,
          status: 409,
          error_code: 'idempotency_replayed',
          attempts: [],
        },
      ],
      next_cursor: null,
    },
  }))
  const { screen } = await renderApp('/request-logs')
  await userEvent.click(
    screen.getByRole('button', { name: failedId, exact: true })
  )
  const detail = screen.getByRole('dialog', { name: '请求日志详情' })
  await expect
    .element(detail.getByRole('link', { name: '查看请求诊断' }))
    .toHaveAttribute('href', `/requests/${failedId}`)
  await expect
    .element(detail.getByRole('link', { name: '查看请求账务' }))
    .toHaveAttribute('href', `/requests/${successId}`)
})
