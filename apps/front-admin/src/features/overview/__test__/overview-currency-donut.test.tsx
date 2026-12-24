import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAuthStore } from '@/stores/auth-store'
import { DEFAULT_CURRENCY_REGISTRY } from '@/lib/money'
import { computeCurrencyDonutSlices } from '../overview-currency-donut-helpers'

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
})
