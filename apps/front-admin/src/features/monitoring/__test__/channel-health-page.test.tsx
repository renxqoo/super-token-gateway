import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

const healthyChannelId = '11111111-1111-4111-8111-111111111111'
const openChannelId = '22222222-2222-4222-8222-222222222222'

const emptyFailures = {
  connect_error: 0,
  supplier_funding_failed: 0,
  upstream_quota_depleted: 0,
  auth_error: 0,
  rate_limited_429: 0,
  channel_saturated: 0,
  upstream_5xx: 0,
  logical_stream_error: 0,
  first_content_timeout: 0,
  stream_interrupted: 0,
  client_error: 0,
  client_aborted: 0,
}

const summaryPayload = {
  window: '1h',
  since: '2026-12-07T00:00:00.000Z',
  total_channels: 2,
  overall: {
    attempts_total: 120,
    success_total: 108,
    complete_deliveries: 105,
    channel_failures_total: 12,
    complete_rate: 0.875,
    success_rate: 0.9,
    error_rate: 0.1,
    rate_limit_rate: 0.05,
    p50_ttft_ms: 420,
    p95_ttft_ms: 1450,
    avg_ttft_ms: 510,
    avg_tps: 68.4,
    cache_hit_rate: 0.62,
    failures: { ...emptyFailures, rate_limited_429: 6, upstream_5xx: 6 },
    failover_out_total: 9,
    failover_in_success_total: 8,
    in_place_cache_retries: 2,
    ambiguous_retry_blocked: 1,
    margin_guard_blocked: 3,
    subsidy_loss_by_currency: { USD: '104760000000000000' },
    input_tokens_total: 80_000,
    cached_input_tokens_total: 50_000,
    cache_write_tokens_total: 4_000,
    output_tokens_total: 12_000,
  },
  summary_counts: {
    healthy: 1,
    degraded: 0,
    open: 1,
    cooldown: 0,
    slow_start: 0,
    drained: 0,
    deweighted: 0,
    disabled: 0,
  },
  channels: [
    {
      channel_id: healthyChannelId,
      channel_name: 'Primary OpenAI',
      account_id: '33333333-3333-4333-8333-333333333333',
      adapter_name: 'openai',
      enabled: true,
      effective_status: 'HEALTHY',
      state: 'CLOSED',
      consecutive_failures: 0,
      ewma_latency_ms: 380,
      ewma_tokens_per_sec: 72.5,
      latency_p50_ms: 340,
      latency_p95_ms: 880,
      latency_p99_ms: 1420,
      tps_p50: 74.0,
      tps_p90: 52.3,
      in_flight: 3,
      concurrency_utilization: 0.3,
      open_remaining_ms: 0,
      cooldown_remaining_ms: 0,
      cooldown_reason: null,
      active_tracks: [],
      window_success_rate: 0.99,
      window_samples: 100,
      complete_rate_60s: 0.99,
      slow_start_ratio: 1,
      slow_start_remaining_ms: 0,
      probe_in_flight: false,
      backoff_level: 0,
      runtime_override: null,
      attempts_total: 100,
      success_total: 99,
      complete_deliveries: 99,
      channel_failures_total: 1,
      complete_rate: 0.99,
      success_rate: 0.99,
      error_rate: 0.01,
      rate_limit_rate: 0,
      p50_ttft_ms: 350,
      p95_ttft_ms: 920,
      avg_ttft_ms: 410,
      avg_tps: 72.5,
      cache_hit_rate: 0.75,
      failures: { ...emptyFailures, upstream_5xx: 1 },
      failover_out_total: 1,
      failover_in_success_total: 8,
      in_place_cache_retries: 2,
      ambiguous_retry_blocked: 0,
      margin_guard_blocked: 0,
      subsidy_loss_by_currency: {},
      input_tokens_total: 60_000,
      cached_input_tokens_total: 45_000,
      cache_write_tokens_total: 3_000,
      output_tokens_total: 10_000,
      timeline: [
        {
          bucket_start: '2026-12-07T00:54:00.000Z',
          bucket_end: '2026-12-07T00:56:00.000Z',
          status: 'ok' as const,
          attempts: 50,
          complete_deliveries: 50,
          channel_failures: 0,
          rate_limited_429: 0,
          complete_rate: 1,
          failover_out: 0,
        },
        {
          bucket_start: '2026-12-07T00:56:00.000Z',
          bucket_end: '2026-12-07T00:58:00.000Z',
          status: 'ok' as const,
          attempts: 50,
          complete_deliveries: 49,
          channel_failures: 1,
          rate_limited_429: 0,
          complete_rate: 0.98,
          failover_out: 1,
        },
      ],
    },
    {
      channel_id: openChannelId,
      channel_name: 'Backup Anthropic',
      route_quarantines: [
        {
          route_id: 'aaaaaaa1-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          incident_id: 'aaaaaaa2-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          can_verify: true,
          model: 'isolated-model',
          operation: 'messages',
          reason: 'upstream_quota_depleted',
          scope: 'route',
          retry_at_ms: Date.parse('2026-12-07T01:00:00.000Z'),
          verification_in_progress: false,
        },
        {
          route_id: 'aaaaaaa3-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          incident_id: 'aaaaaaa4-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          can_verify: false,
          model: 'cooling-model',
          operation: 'chat',
          reason: 'upstream_quota_depleted',
          scope: 'channel',
          retry_at_ms: Date.parse('2026-12-07T01:05:00.000Z'),
          verification_in_progress: false,
        },
      ],
      account_id: '44444444-4444-4444-8444-444444444444',
      adapter_name: 'anthropic',
      enabled: true,
      effective_status: 'OPEN',
      state: 'OPEN',
      consecutive_failures: 5,
      ewma_latency_ms: 2100,
      ewma_tokens_per_sec: 28.0,
      latency_p50_ms: 1150,
      latency_p95_ms: 3900,
      latency_p99_ms: 6200,
      tps_p50: 30.0,
      tps_p90: 14.2,
      in_flight: 8,
      concurrency_utilization: 0.8,
      open_remaining_ms: 42_000,
      cooldown_remaining_ms: 0,
      cooldown_reason: null,
      active_tracks: [],
      window_success_rate: 0.45,
      window_samples: 20,
      complete_rate_60s: 0.3,
      slow_start_ratio: 1,
      slow_start_remaining_ms: 0,
      probe_in_flight: false,
      backoff_level: 2,
      runtime_override: null,
      attempts_total: 20,
      success_total: 9,
      complete_deliveries: 6,
      channel_failures_total: 11,
      complete_rate: 0.3,
      success_rate: 0.45,
      error_rate: 0.55,
      rate_limit_rate: 0.3,
      p50_ttft_ms: 1100,
      p95_ttft_ms: 4200,
      avg_ttft_ms: 1400,
      avg_tps: 28.0,
      cache_hit_rate: 0.2,
      failures: { ...emptyFailures, rate_limited_429: 6, upstream_5xx: 5 },
      failover_out_total: 8,
      failover_in_success_total: 0,
      in_place_cache_retries: 0,
      ambiguous_retry_blocked: 1,
      margin_guard_blocked: 3,
      subsidy_loss_by_currency: { USD: '104760000000000000' },
      input_tokens_total: 20_000,
      cached_input_tokens_total: 5_000,
      cache_write_tokens_total: 1_000,
      output_tokens_total: 2_000,
      timeline: [
        {
          bucket_start: '2026-12-07T00:54:00.000Z',
          bucket_end: '2026-12-07T00:56:00.000Z',
          status: 'degraded' as const,
          attempts: 10,
          complete_deliveries: 8,
          channel_failures: 2,
          rate_limited_429: 2,
          complete_rate: 0.8,
          failover_out: 2,
        },
        {
          bucket_start: '2026-12-07T00:56:00.000Z',
          bucket_end: '2026-12-07T00:58:00.000Z',
          status: 'outage' as const,
          attempts: 10,
          complete_deliveries: 2,
          channel_failures: 8,
          rate_limited_429: 4,
          complete_rate: 0.2,
          failover_out: 5,
        },
      ],
    },
  ],
  nodes: [
    {
      node_id: 'gw-node-a',
      updated_at_ms: Date.parse('2026-12-07T01:00:00.000Z'),
      channels: [
        {
          channel_id: openChannelId,
          state: 'OPEN',
          consecutive_failures: 5,
          ewma_latency_ms: 2100,
          ewma_tokens_per_sec: 28,
          latency_p99_ms: 6200,
          tps_p90: 14.2,
          open_remaining_ms: 42_000,
          cooldown_remaining_ms: 0,
          probe_in_flight: false,
          backoff_level: 2,
        },
      ],
    },
  ],
}

beforeEach(() => {
  adminServer.reset()
  useAuthStore.getState().setSession(testSession)
  adminServer.on('GET /channels/health/summary', () => ({
    body: summaryPayload,
  }))
  adminServer.on('GET /channels/health/timeseries', () => ({
    body: {
      from: '2026-12-07T00:00:00.000Z',
      to: '2026-12-07T01:00:00.000Z',
      granularity: 'minute',
      items: [
        {
          ...summaryPayload.channels[1],
          bucket: '2026-12-07T00:55:00.000Z',
        },
      ],
    },
  }))
  adminServer.on('GET /channels/health/events', () => ({
    body: {
      items: [
        {
          id: '55555555-5555-4555-8555-555555555555',
          occurred_at: '2026-12-07T00:58:00.000Z',
          node_id: 'gw-node-a',
          channel_id: openChannelId,
          account_id: null,
          model: 'claude-3-7-sonnet',
          event_type: 'CIRCUIT_OPEN',
          severity: 'critical',
          reason: 'upstream_5xx burst',
          detail: { failures: 5 },
        },
      ],
      next_cursor: null,
    },
  }))
  adminServer.on(`POST /channels/${openChannelId}/test`, () => ({
    body: {
      channel_id: openChannelId,
      channel_name: 'Backup Anthropic',
      enabled: true,
      sync_status: 'SYNCED',
      mode: 'live',
      ok: true,
      health: null,
      probe: { ok: true, reachable: true, http_status: 200, recovered: true },
      preview: {},
    },
  }))
  adminServer.on(`PUT /channels/${openChannelId}/runtime-override`, () => ({
    body: {
      override: {
        channel_id: openChannelId,
        mode: 'DRAINED',
        weight_factor: 1,
        reason: '维护排空',
        expires_at: null,
        updated_by: 'admin',
        updated_at: '2026-12-07T01:00:00.000Z',
      },
      config_epoch: 12,
    },
  }))
})

it('renders SLA card grid and table view, opens trend/events/node drawer, and submits probe + runtime override', async () => {
  const { screen } = await renderApp('/channel-health')

  await expect
    .element(screen.getByRole('button', { name: 'Primary OpenAI' }).first())
    .toBeVisible()
  await expect.element(screen.getByText(/上次刷新 /)).toBeVisible()
  await expect
    .element(screen.getByRole('button', { name: /刷新 \d+s/ }))
    .toBeVisible()
  await expect.element(screen.getByText('触发熔断')).toBeVisible()
  await expect.element(screen.getByText('8 在途').first()).toBeVisible()
  await expect.element(screen.getByText(/补贴亏损 USD 0\.10476/)).toBeVisible()

  await userEvent.hover(
    screen.getByRole('img', { name: /故障，完成率 20\.0%/ }).first()
  )
  await expect.element(screen.getByText(/10次\/8败\/429:4/)).toBeVisible()

  await userEvent.click(screen.getByRole('button', { name: '表格' }))
  await expect.element(screen.getByText('渠道实时健康矩阵')).toBeVisible()
  await expect.element(screen.getByText('熔断剩余 42s')).toBeVisible()
  await expect.element(screen.getByText('占用 80.0%')).toBeVisible()
  await expect.element(screen.getByText('实时 P99 6.20 s')).toBeVisible()

  await userEvent.click(
    screen.getByRole('button', { name: '更多操作' }).first()
  )
  await expect
    .element(screen.getByRole('menuitem', { name: '检查连通性' }))
    .toBeVisible()
  await expect
    .element(screen.getByRole('menuitem', { name: '重置软故障' }))
    .toBeVisible()
  await userEvent.keyboard('{Escape}')
  await userEvent.click(screen.getByRole('button', { name: '卡片' }))

  await userEvent.click(
    screen.getByRole('button', { name: 'Backup Anthropic' }).first()
  )
  const drawer = screen.getByRole('dialog', {
    name: '渠道健康详情：Backup Anthropic',
  })
  await expect.element(drawer.getByText('窗口红绿健康时间条')).toBeVisible()
  await expect.element(drawer.getByText('8 在途（80.0%）')).toBeVisible()
  await expect
    .element(drawer.getByText('1.15 s / 3.90 s / 6.20 s'))
    .toBeVisible()
  await expect
    .element(drawer.getByText('30.0 tok/s / 14.2 tok/s'))
    .toBeVisible()
  await expect.element(drawer.getByText('USD 0.10476')).toBeVisible()
  await expect.element(drawer.getByText('窗口内异常分类明细')).toBeVisible()

  await userEvent.click(drawer.getByRole('tab', { name: '状态与探测事件' }))
  await expect.element(drawer.getByText(/upstream_5xx burst/)).toBeVisible()

  await userEvent.click(drawer.getByRole('tab', { name: '多节点实时视图' }))
  await expect.element(drawer.getByText('gw-node-a')).toBeVisible()

  await userEvent.click(drawer.getByRole('button', { name: '检查连通性' }))
  await vi.waitFor(() =>
    expect(
      adminServer.requestsTo(`POST /channels/${openChannelId}/test`)
    ).toHaveLength(1)
  )
  expect(
    adminServer.requestsTo(`POST /channels/${openChannelId}/test`)[0]?.body
  ).toMatchObject({ mode: 'live', probe_mode: 'models' })

  await expect
    .element(drawer.getByText('isolated-model · messages'))
    .toBeVisible()
  await expect.element(drawer.getByText(/路由隔离.*上游额度耗尽/)).toBeVisible()
  await expect.element(drawer.getByText('cooling-model · chat')).toBeVisible()
  await expect.element(drawer.getByText(/渠道隔离.*暂不可验证/)).toBeVisible()
  await userEvent.click(drawer.getByRole('button', { name: '运行推理验证' }))
  await vi.waitFor(() =>
    expect(
      adminServer.requestsTo(`POST /channels/${openChannelId}/test`)
    ).toHaveLength(2)
  )
  expect(
    adminServer.requestsTo(`POST /channels/${openChannelId}/test`)[1]?.body
  ).toMatchObject({
    probe_mode: 'chat_minimal',
    route_id: 'aaaaaaa1-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    incident_id: 'aaaaaaa2-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    operation: 'messages',
    recover_on_success: true,
  })

  await userEvent.click(drawer.getByRole('button', { name: '人工排空 / 降权' }))
  const overrideDialog = screen.getByRole('dialog', {
    name: '人工排空 / 降权：Backup Anthropic',
  })
  await userEvent.fill(
    overrideDialog.getByLabelText('操作原因（选填）'),
    '维护排空'
  )
  await userEvent.click(overrideDialog.getByRole('button', { name: '保存' }))
  await vi.waitFor(() =>
    expect(
      adminServer.requestsTo(`PUT /channels/${openChannelId}/runtime-override`)
    ).toHaveLength(1)
  )
  expect(
    adminServer.requestsTo(`PUT /channels/${openChannelId}/runtime-override`)[0]
      ?.body
  ).toMatchObject({ mode: 'DRAINED', reason: '维护排空' })
})

it.each(['chat-primary', 'chat-secondary'])(
  'carries the %s model filter from the matrix to the channel trend',
  async (model) => {
    const { screen } = await renderApp(`/channel-health?model=${model}`)
    await userEvent.click(
      screen.getByRole('button', { name: 'Backup Anthropic' }).first()
    )
    await vi.waitFor(() =>
      expect(
        adminServer.requestsTo('GET /channels/health/timeseries')[0]?.params
      ).toMatchObject({ channel_id: openChannelId, model })
    )
  }
)

it('loads older channel events using the returned cursor', async () => {
  const cursor = {
    before_occurred_at: '2026-12-07T00:58:00.000Z',
    before_id: '55555555-5555-4555-8555-555555555555',
  }
  adminServer.on('GET /channels/health/events', ({ params }) => ({
    body: {
      items: [
        {
          id: params.before_id ? 'older' : cursor.before_id,
          occurred_at: cursor.before_occurred_at,
          node_id: 'test-node',
          channel_id: openChannelId,
          event_type: 'CIRCUIT_OPEN',
          severity: 'critical',
          reason: params.before_id ? 'older incident' : 'recent incident',
          detail: {},
        },
      ],
      next_cursor: params.before_id ? null : cursor,
    },
  }))
  const { screen } = await renderApp('/channel-health')
  await userEvent.click(
    screen.getByRole('button', { name: 'Backup Anthropic' }).first()
  )
  const drawer = screen.getByRole('dialog', {
    name: '渠道健康详情：Backup Anthropic',
  })
  await userEvent.click(drawer.getByRole('tab', { name: '状态与探测事件' }))
  await userEvent.click(drawer.getByRole('button', { name: '加载更早的事件' }))
  await expect.element(drawer.getByText(/older incident/)).toBeVisible()
  await expect.element(drawer.getByText(/recent incident/)).toBeVisible()
  expect(
    adminServer
      .requestsTo('GET /channels/health/events')
      .map(({ params }) => params)
  ).toContainEqual({ channel_id: openChannelId, limit: 50, ...cursor })
})

it.each([null, '2029-06-07T00:00:00.000Z'])(
  'preserves a drain expiry of %s when editing only the reason',
  async (expires_at) => {
    adminServer.on('GET /channels/health/summary', () => ({
      body: {
        ...summaryPayload,
        channels: [
          summaryPayload.channels[0],
          {
            ...summaryPayload.channels[1],
            runtime_override: {
              channel_id: openChannelId,
              mode: 'DRAINED',
              weight_factor: 1,
              expires_at,
              reason: '原有维护说明',
            },
          },
        ],
      },
    }))
    const { screen } = await renderApp('/channel-health')
    await userEvent.click(
      screen.getByRole('button', { name: 'Backup Anthropic' }).first()
    )
    const drawer = screen.getByRole('dialog', {
      name: '渠道健康详情：Backup Anthropic',
    })
    await userEvent.click(
      drawer.getByRole('button', { name: '人工排空 / 降权' })
    )
    const editor = screen.getByRole('dialog', {
      name: '人工排空 / 降权：Backup Anthropic',
    })
    await userEvent.fill(
      editor.getByLabelText('操作原因（选填）'),
      '新维护说明'
    )
    await userEvent.click(editor.getByRole('button', { name: '保存' }))
    await vi.waitFor(() =>
      expect(
        adminServer.requestsTo(
          `PUT /channels/${openChannelId}/runtime-override`
        )[0]?.body
      ).toMatchObject({ mode: 'DRAINED', reason: '新维护说明', expires_at })
    )
  }
)
