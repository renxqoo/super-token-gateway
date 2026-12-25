import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { DEFAULT_CURRENCY_REGISTRY } from '@gateway/console-ui/lib/money'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAuthStore } from '@/stores/auth-store'
import {
  computeCurrencyDonutSlices,
  formatCompactCenterTotal,
  formatReportingEquivalent,
} from '../overview-currency-donut-helpers'
import { fillHourlyPulseSeries } from '../overview-ttft-helpers'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

describe('OverviewCurrencyDonut FX conversion & Overview layout skeleton', () => {
  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
  })

  it('symptom: P0-2 computes multi-currency donut shares using net_revenue_reporting_atoms instead of raw nominal amounts', () => {
    const slices = computeCurrencyDonutSlices(
      {
        CNY: {
          request_count: '10',
          error_count: '0',
          customer_revenue_atoms: '500000000',
          refunded_atoms: '0',
          net_revenue_atoms: '500000000',
          net_revenue_reporting_atoms: '68965517',
          supplier_cost_usd_atoms: '50000000',
        },
        USD: {
          request_count: '4',
          error_count: '0',
          customer_revenue_atoms: '6200000',
          refunded_atoms: '0',
          net_revenue_atoms: '6200000',
          net_revenue_reporting_atoms: '6200000',
          supplier_cost_usd_atoms: '4000000',
        },
      },
      'USD',
      DEFAULT_CURRENCY_REGISTRY
    )

    const cny = slices.find((s) => s.code === 'CNY')
    const usd = slices.find((s) => s.code === 'USD')
    expect(cny).toBeDefined()
    expect(usd).toBeDefined()
    expect(cny!.sharePct).toBeCloseTo(91.75, 1)
    expect(usd!.sharePct).toBeCloseTo(8.25, 1)
    expect(cny!.sharePct).toBeLessThan(95)
    expect(usd!.sharePct).toBeGreaterThan(5)
  })

  it('falls back to raw net_revenue_atoms only when net_revenue_reporting_atoms is null or undefined', () => {
    const slices = computeCurrencyDonutSlices(
      {
        USD: {
          request_count: '5',
          error_count: '0',
          customer_revenue_atoms: '10000000000',
          refunded_atoms: '0',
          net_revenue_atoms: '10000000000',
          net_revenue_reporting_atoms: null,
          supplier_cost_usd_atoms: '5000000000',
        },
        POINTS: {
          request_count: '5',
          error_count: '0',
          customer_revenue_atoms: '10000000000',
          refunded_atoms: '0',
          net_revenue_atoms: '10000000000',
          supplier_cost_usd_atoms: '5000000000',
        },
      },
      'USD',
      DEFAULT_CURRENCY_REGISTRY
    )

    const usd = slices.find((s) => s.code === 'USD')
    const pts = slices.find((s) => s.code === 'POINTS')
    expect(usd!.sharePct).toBeCloseTo(50, 1)
    expect(pts!.sharePct).toBeCloseTo(50, 1)
  })

  it('renders FX-converted reporting equivalent alongside native amounts and layout-matched loading skeleton on /', async () => {
    let releaseOverview!: () => void
    const overviewPending = new Promise<void>((resolve) => {
      releaseOverview = resolve
    })

    adminServer.on('GET /quickstart/status', () => ({
      body: {
        initialized: true,
        has_super_admin: true,
        has_channel: true,
        has_model: true,
      },
    }))
    adminServer.on('GET /dashboard/overview', async () => {
      await overviewPending
      return {
        body: {
          from: '2026-11-24',
          to: '2026-12-24',
          reporting_base_currency: 'USD',
          revenue_by_currency: {
            CNY: {
              request_count: '10',
              error_count: '0',
              customer_revenue_atoms: '500000000',
              refunded_atoms: '0',
              net_revenue_atoms: '500000000',
              net_revenue_reporting_atoms: '70000000',
              supplier_cost_usd_atoms: '50000000',
            },
            USD: {
              request_count: '2',
              error_count: '0',
              customer_revenue_atoms: '6300000',
              refunded_atoms: '0',
              net_revenue_atoms: '6300000',
              net_revenue_reporting_atoms: '6300000',
              supplier_cost_usd_atoms: '4000000',
            },
          },
          reporting_summary: {
            currency: 'USD',
            net_customer_revenue_atoms: '76300000',
            supplier_cost_atoms: '54000000',
            gross_margin_atoms: '22300000',
            subsidy_atoms: '0',
            unconverted_currencies: [],
          },
          usd_summary: {
            points_per_usd: '1000',
            net_customer_revenue_usd_atoms: '76300000',
            supplier_cost_usd_atoms: '54000000',
            gross_margin_usd_atoms: '22300000',
          },
          organizations: { total: 2, active: 2, disabled: 0, frozen_debt: 0 },
          channel_health: {
            channels_total: 1,
            channels_enabled: 1,
            channels_auto_disabled: 0,
            keys_total: 1,
            keys_healthy: 1,
            keys_cooling_down: 0,
            keys_disabled: 0,
          },
        },
      }
    })

    const { screen } = await renderApp('/')

    const skeleton = screen.getByRole('status', { name: '加载经营概览数据' })
    await expect.element(skeleton).toBeInTheDocument()
    expect(
      skeleton.element().querySelectorAll('[data-slot="overview-kpi-skeleton"]')
    ).toHaveLength(4)
    expect(
      skeleton
        .element()
        .querySelectorAll('[data-slot="overview-chart-skeleton"]')
    ).toHaveLength(2)
    expect(screen.getByRole('status', { name: '加载中' }).query()).toBeNull()

    releaseOverview()

    await expect.element(screen.getByText('¥0.50').first()).toBeVisible()
    await expect.element(screen.getByText('≈ $0.07')).toBeVisible()
    await expect.element(screen.getByText('(91.7%)')).toBeVisible()
    await expect.element(screen.getByText('(8.3%)')).toBeVisible()
    expect(screen.getByText('(98.8%)').query()).toBeNull()
  })

  it('symptom: P1-6 and P3-11 surface gateway rejections, reconcile micro-amount donut precision, and fill missing 24h TTFT hourly buckets', async () => {
    expect(
      formatCompactCenterTotal('2131913', 'USD', DEFAULT_CURRENCY_REGISTRY)
    ).toBe('$0.002131913')
    expect(
      formatReportingEquivalent('190800', 'USD', DEFAULT_CURRENCY_REGISTRY)
    ).toBe('$0.0001908')

    const filledSeries = fillHourlyPulseSeries({
      channel_id: null,
      from: '2026-12-23T00:00:00.000Z',
      to: '2026-12-23T23:00:00.000Z',
      bucket: 'hour',
      items: [
        {
          bucket: '2026-12-23T02:00:00.000Z',
          request_count: 5,
          error_count: 0,
          error_rate: 0,
          avg_latency_ms: 400,
          p95_latency_ms: 520,
          avg_ttft_ms: 180,
          p95_ttft_ms: 210,
        },
        {
          bucket: '2026-12-23T14:00:00.000Z',
          request_count: 8,
          error_count: 1,
          error_rate: 0.125,
          avg_latency_ms: 500,
          p95_latency_ms: 680,
          avg_ttft_ms: 220,
          p95_ttft_ms: 340,
        },
      ],
    })
    expect(filledSeries).toHaveLength(24)
    expect(filledSeries[0]?.label).toBe('00:00')
    expect(filledSeries[0]?.ttft).toBeNull()
    expect(filledSeries[2]?.label).toBe('02:00')
    expect(filledSeries[2]?.ttft).toBe(210)
    expect(filledSeries[8]?.label).toBe('08:00')
    expect(filledSeries[8]?.ttft).toBeNull()
    expect(filledSeries[14]?.label).toBe('14:00')
    expect(filledSeries[14]?.ttft).toBe(340)
    expect(filledSeries[23]?.label).toBe('23:00')

    adminServer.on('GET /quickstart/status', () => ({
      body: {
        initialized: true,
        has_super_admin: true,
        has_channel: true,
        has_model: true,
      },
    }))
    adminServer.on('GET /dashboard/overview', () => ({
      body: {
        from: '2026-11-24',
        to: '2026-12-24',
        reporting_base_currency: 'USD',
        gateway_rejected_count: '34',
        request_summary: {
          settled_requests: '10',
          charge_errors: '0',
          gateway_rejected: '34',
          total_errors: '34',
        },
        revenue_by_currency: {
          USD: {
            request_count: '8',
            error_count: '0',
            customer_revenue_atoms: '1941113',
            refunded_atoms: '0',
            net_revenue_atoms: '1941113',
            net_revenue_reporting_atoms: '1941113',
            supplier_cost_usd_atoms: '500000',
          },
          CNY: {
            request_count: '2',
            error_count: '0',
            customer_revenue_atoms: '1383300',
            refunded_atoms: '0',
            net_revenue_atoms: '1383300',
            net_revenue_reporting_atoms: '190800',
            supplier_cost_usd_atoms: '100000',
          },
        },
        reporting_summary: {
          currency: 'USD',
          net_customer_revenue_atoms: '2131913',
          supplier_cost_atoms: '600000',
          gross_margin_atoms: '1531913',
          subsidy_atoms: '0',
          unconverted_currencies: [],
        },
        usd_summary: {
          points_per_usd: '1000',
          net_customer_revenue_usd_atoms: '2131913',
          supplier_cost_usd_atoms: '600000',
          gross_margin_usd_atoms: '1531913',
        },
        organizations: { total: 2, active: 2, disabled: 0, frozen_debt: 0 },
        channel_health: {
          channels_total: 1,
          channels_enabled: 1,
          channels_auto_disabled: 0,
          keys_total: 1,
          keys_healthy: 1,
          keys_cooling_down: 0,
          keys_disabled: 0,
        },
      },
    }))
    adminServer.on('GET /channels/health/timeseries', () => ({
      body: {
        channel_id: null,
        from: '2026-12-23T00:00:00.000Z',
        to: '2026-12-23T23:00:00.000Z',
        bucket: 'hour',
        items: [
          {
            bucket: '2026-12-23T02:00:00.000Z',
            request_count: 5,
            error_count: 0,
            error_rate: 0,
            avg_latency_ms: 400,
            p95_latency_ms: 520,
            avg_ttft_ms: 180,
            p95_ttft_ms: 210,
          },
          {
            bucket: '2026-12-23T14:00:00.000Z',
            request_count: 8,
            error_count: 1,
            error_rate: 0.125,
            avg_latency_ms: 500,
            p95_latency_ms: 680,
            avg_ttft_ms: 220,
            p95_ttft_ms: 340,
          },
        ],
      },
    }))

    const { screen } = await renderApp('/')

    await expect.element(screen.getByText('上游推理可用性')).toBeVisible()
    const rejectLink = screen.getByRole('link', { name: '网关拦截 34' })
    await expect.element(rejectLink).toBeVisible()
    expect(rejectLink.element().getAttribute('href')).toBe('/request-logs')

    await expect.element(screen.getByText('$0.002131913').first()).toBeVisible()
    await expect.element(screen.getByText('$0.001941113')).toBeVisible()
    await expect.element(screen.getByText('≈ $0.0001908')).toBeVisible()
    expect(screen.getByText('$0.0021', { exact: true }).query()).toBeNull()
    expect(screen.getByText('≈ $0.0002', { exact: true }).query()).toBeNull()

    const ttftChart = screen.getByRole('img', {
      name: '24小时首字延迟与异常率趋势图',
    })
    await expect.element(ttftChart).toBeVisible()
    const axisLabels = Array.from(ttftChart.element().querySelectorAll('text'))
      .map((node) => node.textContent)
      .filter((txt) => txt && /^\d{2}:\d{2}$/.test(txt))
    expect(axisLabels).toEqual(['00:00', '06:00', '12:00', '18:00', '23:00'])
  })
})
