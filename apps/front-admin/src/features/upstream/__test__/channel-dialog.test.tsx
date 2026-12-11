import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

const accountId = '40000000-0000-4000-8000-000000000001'
const publishedId = '40000000-0000-4000-8000-000000000002'
const draftId = '40000000-0000-4000-8000-000000000003'
const channelId = '40000000-0000-4000-8000-000000000004'

const providerPlugin = (
  id: string,
  name: string,
  enabled: boolean,
  version = '1.1.0'
) => ({
  id,
  name,
  version,
  capability: 'PROVIDER',
  kind: 'DECLARATIVE',
  digest: 'digest',
  enabled,
  builtin: false,
  manifest: {},
  webhook_config: null,
  provider_config: {},
  signature: null,
  signing_key_id: null,
  created_at: '2026-12-01T00:00:00.000Z',
})

describe('channel provider plugin', () => {
  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
    adminServer.on('GET /channels', () => ({ body: { items: [], total: 0 } }))
    adminServer.on('GET /channels/health', () => ({ body: { channels: [] } }))
    adminServer.on('GET /upstream-accounts', () => ({
      body: { items: [{ id: accountId, name: 'MiniMax 官方账户' }], total: 1 },
    }))
    adminServer.on('POST /channels', ({ body }) => ({
      status: 201,
      body: { id: channelId, ...(body as object) },
    }))
  })

  it('shows the bound version when editing and submits no provider type', async () => {
    const channel = {
      id: channelId,
      accountId,
      name: 'Existing relay',
      adapterVersionId: publishedId,
      baseUrl: 'https://relay.example.test',
      rpm: 60,
      concurrency: 4,
      enabled: true,
      onboardingRevision: null,
      syncedRevision: 1,
      syncStatus: 'SYNCED',
    }
    adminServer.on('GET /channels', () => ({
      body: { items: [channel], total: 1 },
    }))
    adminServer.on('GET /plugins', () => ({
      body: { items: [providerPlugin(publishedId, 'relay-messages', true)] },
    }))
    adminServer.on(`PATCH /channels/${channelId}`, () => ({ body: channel }))
    const { screen } = await renderApp('/channels')
    await userEvent.click(screen.getByRole('button', { name: '更多操作' }))
    await userEvent.click(screen.getByRole('menuitem', { name: '编辑' }))
    const dialog = screen.getByRole('dialog', { name: '编辑渠道' })
    await expect.element(dialog.getByText('relay-messages@1.1.0')).toBeVisible()
    await expect
      .element(dialog.getByLabelText('供应商类型'))
      .not.toBeInTheDocument()
    await userEvent.fill(dialog.getByLabelText('渠道名称'), 'Renamed relay')
    await userEvent.click(dialog.getByRole('button', { name: '保存' }))
    await vi.waitFor(() =>
      expect(
        adminServer.requestsTo(`PATCH /channels/${channelId}`)
      ).toHaveLength(1)
    )
    const body = adminServer.requestsTo(`PATCH /channels/${channelId}`)[0].body
    expect(body).toMatchObject({ name: 'Renamed relay' })
    expect(body).not.toHaveProperty('kind')
    expect(body).not.toHaveProperty('adapter_version_id')
  })

  it('shows distinguishing account IDs for same-name choices and submits the selected ID', async () => {
    adminServer.on('GET /upstream-accounts', () => ({
      body: {
        items: [accountId, draftId].map((id) => ({ id, name: '同名上游' })),
        total: 2,
      },
    }))
    adminServer.on('GET /plugins', () => ({
      body: { items: [providerPlugin(publishedId, 'relay-messages', true)] },
    }))
    const { screen } = await renderApp('/channels')
    await userEvent.click(screen.getByRole('button', { name: '新建渠道' }))
    await userEvent.fill(screen.getByLabelText('渠道名称'), 'Relay B')
    await userEvent.fill(
      screen.getByLabelText('上游地址'),
      'https://relay.example.test'
    )
    await userEvent.click(screen.getByLabelText('上游账户'))
    await expect
      .element(screen.getByRole('option', { name: '同名上游（00000001）' }))
      .toBeVisible()
    await userEvent.click(
      screen.getByRole('option', { name: '同名上游（00000003）' })
    )
    await userEvent.click(screen.getByLabelText('适配器版本'))
    await userEvent.click(
      screen.getByRole('option', { name: 'relay-messages@1.1.0' })
    )
    await userEvent.click(screen.getByRole('button', { name: '保存' }))
    await vi.waitFor(() =>
      expect(adminServer.requestsTo('POST /channels')).toHaveLength(1)
    )
    expect(adminServer.requestsTo('POST /channels')[0].body).toMatchObject({
      account_id: draftId,
    })
  })

  it.each([
    {
      draftName: 'minimax-anthropic',
      draftVersion: '1.1.0',
      draftFirst: false,
    },
    { draftName: 'minimax-openai', draftVersion: '1.2.0', draftFirst: false },
    { draftName: 'minimax-openai', draftVersion: '1.2.0', draftFirst: true },
  ])(
    'symptom: the channel form offers draft $draftName@$draftVersion (draft first: $draftFirst)',
    async ({ draftName, draftVersion, draftFirst }) => {
      const available = providerPlugin(publishedId, 'minimax-openai', true)
      const draft = providerPlugin(draftId, draftName, false, draftVersion)
      adminServer.on('GET /plugins', () => ({
        body: { items: draftFirst ? [draft, available] : [available, draft] },
      }))
      const { screen } = await renderApp('/channels')
      await userEvent.click(screen.getByRole('button', { name: '新建渠道' }))
      await userEvent.fill(screen.getByLabelText('渠道名称'), 'minimax-openai')
      await userEvent.click(screen.getByLabelText('上游账户'))
      await userEvent.click(
        screen.getByRole('option', { name: 'MiniMax 官方账户', exact: true })
      )
      await userEvent.click(screen.getByLabelText('适配器版本'))

      const published = screen.getByRole('option', {
        name: 'minimax-openai@1.1.0',
        exact: true,
      })
      await expect.element(published).toBeVisible()
      expect(
        screen
          .getByRole('option', {
            name: `${draftName}@${draftVersion}`,
            exact: true,
          })
          .query()
      ).toBeNull()

      await userEvent.click(published)
      await userEvent.fill(
        screen.getByLabelText('上游地址'),
        'https://api.minimax.cn'
      )
      await userEvent.click(screen.getByRole('button', { name: '保存' }))

      await vi.waitFor(() =>
        expect(adminServer.requestsTo('POST /channels')).toHaveLength(1)
      )
      expect(adminServer.requestsTo('POST /channels')[0].body).toMatchObject({
        name: 'minimax-openai',
        account_id: accountId,
        adapter_version_id: publishedId,
      })
    }
  )
})
