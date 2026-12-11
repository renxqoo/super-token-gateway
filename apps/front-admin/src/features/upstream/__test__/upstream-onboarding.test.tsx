import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

const adapterVersionId = '40000000-0000-4000-8000-000000000023'
const accountId = '40000000-0000-4000-8000-000000000021'
const channelId = '40000000-0000-4000-8000-000000000022'

beforeEach(() => {
  adminServer.reset()
  useAuthStore.getState().setSession(testSession)
})

it('resumes a saved upstream and enables its channel only after successful verification', async () => {
  const account = {
    id: accountId,
    name: 'Relay test',
    state: 'ACTIVE',
    gateway_state: 'ACTIVE',
    syncStatus: 'SYNCED',
  }
  const channel = {
    id: channelId,
    adapterVersionId,
    name: account.name,
    baseUrl: 'https://relay.example.test',
    accountId,
    state: 'DRAFT',
    pendingState: null as 'ACTIVE' | null,
    connectionRevision: 1,
    verifiedConnectionRevision: null as number | null,
    providerBindingRevision: 7,
    syncStatus: 'SYNCED',
  }
  let hasAccount = false
  let hasChannel = false
  adminServer.on('GET /upstream-accounts', () => ({
    body: {
      items: hasAccount
        ? [
            {
              ...account,
              channel_count: hasChannel ? 1 : 0,
              enabled_channel_count: channel.state === 'ACTIVE' ? 1 : 0,
              onboarding_pending:
                hasChannel &&
                channel.state === 'DRAFT' &&
                (channel.verifiedConnectionRevision === null ||
                  channel.syncStatus !== 'SYNCED'),
              onboarding_verified:
                hasChannel &&
                channel.state === 'DRAFT' &&
                channel.verifiedConnectionRevision === 1 &&
                channel.syncStatus === 'SYNCED',
            },
          ]
        : [],
      total: hasAccount ? 1 : 0,
    },
  }))
  adminServer.on('POST /upstream-accounts', () => {
    hasAccount = true
    return { status: 201, body: account }
  })
  adminServer.on('GET /plugins', () => ({
    body: {
      items: [
        {
          id: adapterVersionId,
          name: 'openai',
          version: 'builtin:1.1.0',
          enabled: true,
        },
      ],
    },
  }))
  adminServer.on('GET /channels', () => ({
    body: { items: hasChannel ? [channel] : [], total: hasChannel ? 1 : 0 },
  }))
  adminServer.on('POST /channels', () => {
    hasChannel = true
    return { status: 201, body: channel }
  })
  adminServer.on(`GET /upstream-accounts/${accountId}/balances`, () => ({
    body: { items: [] },
  }))
  adminServer.on(
    `GET /upstream-accounts/${accountId}/accounting-connections`,
    () => ({
      body: { items: [] },
    })
  )
  const testPath = `POST /channels/${channelId}/test`
  const enablePath = `PATCH /channels/${channelId}`
  adminServer.on(testPath, ({ body }) => {
    const success =
      (body as { upstream_model?: string }).upstream_model === 'test-model'
    channel.verifiedConnectionRevision = success ? 1 : null
    return {
      body: {
        ok: success,
        verified_connection_revision: channel.verifiedConnectionRevision,
        probe: {
          ok: success,
          reachable: true,
          http_status: success ? 200 : 404,
          probe_method: success ? 'POST' : 'GET',
        },
      },
    }
  })
  adminServer.on(enablePath, () => {
    if (channel.pendingState === null) {
      channel.pendingState = 'ACTIVE'
      channel.syncStatus = 'FAILED'
      return {
        status: 504,
        body: {
          error: { code: 'gateway_timeout', message: 'fixture timeout' },
        },
      }
    }
    channel.state = 'ACTIVE'
    channel.syncStatus = 'SYNCED'
    channel.pendingState = null
    return { body: channel }
  })

  const { screen } = await renderApp('/upstream-accounts')
  await userEvent.click(screen.getByRole('button', { name: '接入上游' }))
  const create = screen.getByRole('dialog', { name: '创建上游账户' })
  await expect
    .element(create.getByText('填写便于识别的账户名称。'))
    .toBeVisible()
  await expect.element(create.getByText(/Kie\.ai/i)).not.toBeInTheDocument()
  await userEvent.fill(create.getByLabelText('账户显示名'), account.name)
  await userEvent.click(create.getByRole('button', { name: '创建并配置渠道' }))
  const configure = screen.getByRole('dialog', { name: '配置上游渠道' })
  await userEvent.click(configure.getByRole('button', { name: '稍后配置' }))
  const detail = screen.getByRole('dialog', { name: '上游账户详情' })
  await userEvent.click(detail.getByRole('button', { name: '关闭' }))
  await userEvent.click(screen.getByRole('button', { name: '待配置' }))

  await userEvent.fill(configure.getByLabelText('上游地址'), channel.baseUrl)
  await userEvent.fill(configure.getByLabelText('API Key'), 'example-test-key')
  await userEvent.click(configure.getByRole('button', { name: '保存并测试' }))
  await expect
    .element(configure.getByText('请选择已发布的适配器版本'))
    .toBeVisible()
  expect(adminServer.requestsTo('POST /channels')).toHaveLength(0)
  await userEvent.click(configure.getByLabelText('适配器版本'))
  await userEvent.click(
    screen.getByRole('option', { name: 'openai@builtin:1.1.0' })
  )
  await userEvent.click(configure.getByRole('button', { name: '保存并测试' }))
  const verify = screen.getByRole('dialog', { name: '测试并启用渠道' })
  await expect
    .element(verify.getByRole('button', { name: '启用渠道' }))
    .toBeDisabled()
  expect(adminServer.requestsTo('POST /channels')).toEqual([
    expect.objectContaining({
      body: expect.objectContaining({
        account_id: accountId,
        adapter_version_id: adapterVersionId,
      }),
    }),
  ])
  expect(adminServer.requestsTo(testPath)).toHaveLength(0)
  await userEvent.click(verify.getByRole('button', { name: '稍后继续' }))
  await userEvent.click(detail.getByRole('button', { name: '关闭' }))
  await userEvent.click(screen.getByRole('button', { name: '待验证' }))
  await userEvent.click(detail.getByRole('button', { name: '继续接入' }))
  await userEvent.click(verify.getByRole('button', { name: '测试连接' }))
  await expect
    .element(verify.getByRole('alert'))
    .toHaveTextContent('上游可达，仍需验证')
  await expect
    .element(verify.getByRole('button', { name: '启用渠道' }))
    .toBeDisabled()
  expect(adminServer.requestsTo(enablePath)).toHaveLength(0)

  await userEvent.fill(
    verify.getByLabelText('上游探测模型（选填）'),
    'test-model'
  )
  await userEvent.click(verify.getByRole('button', { name: '测试连接' }))
  await expect
    .element(verify.getByRole('status'))
    .toHaveTextContent('连接测试通过')
  await userEvent.click(verify.getByRole('button', { name: '稍后继续' }))
  await userEvent.click(detail.getByRole('button', { name: '关闭' }))
  await userEvent.click(screen.getByRole('button', { name: '待启用' }))
  await userEvent.click(detail.getByRole('button', { name: '继续接入' }))
  await userEvent.click(verify.getByRole('button', { name: '启用渠道' }))
  await expect.element(verify.getByText('网关响应超时')).toBeVisible()
  await userEvent.click(verify.getByRole('button', { name: '稍后继续' }))
  await userEvent.click(detail.getByRole('button', { name: '关闭' }))
  await userEvent.click(screen.getByRole('button', { name: '待验证' }))
  await userEvent.click(detail.getByRole('button', { name: '继续接入' }))
  await userEvent.click(verify.getByRole('button', { name: '重试确认启用' }))
  await expect.element(detail.getByText('已启用 1 / 共 1 个渠道')).toBeVisible()
  expect(adminServer.requestsTo(enablePath)).toEqual([
    expect.objectContaining({
      body: { state: 'ACTIVE', expected_connection_revision: 1 },
    }),
    expect.objectContaining({
      body: { state: 'ACTIVE', expected_connection_revision: 1 },
    }),
  ])
  expect(adminServer.requestsTo(testPath)).toHaveLength(2)
  expect(
    adminServer.requestsTo(`POST /upstream-accounts/${accountId}/recharges`)
  ).toHaveLength(0)
})
