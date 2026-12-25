import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { adminServer, testSession } from '@/test-utils/admin-server'
import { resetCurrencyRegistry } from '@gateway/console-ui/lib/money'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { type AdminApiKey } from '@/api/observability'
import { useAuthStore } from '@/stores/auth-store'
import { EditApiKeyDialog } from '../edit-api-key-dialog'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

const testKey: AdminApiKey = {
  id: '96000000-0000-4000-8000-000000000001',
  organization_id: '96000000-0000-4000-8000-000000000002',
  organization_name: 'Key Test Org',
  organization_slug: 'key-test',
  organization_currency: 'USD',
  created_by_user_id: null,
  member_user_id: null,
  name: 'Prod Key',
  key_prefix: 'sk_live_prod',
  allowed_models: null,
  tags: ['prod'],
  rpm_limit: 60,
  tpm_limit: null,
  max_concurrency: 10,
  spend_limit_atoms: null,
  spend_limit_window: null,
  enabled: true,
  revoked_at: null,
  expires_at: '2026-12-31T23:59:59.000Z',
  last_used_at: null,
  created_at: '2026-12-01T00:00:00.000Z',
}

describe('EditApiKeyDialog regressions (P0 datetime-local step=1)', () => {
  beforeEach(() => {
    adminServer.reset()
    resetCurrencyRegistry()
    useAuthStore.getState().setSession(testSession)
    adminServer.on('GET /currencies', () => ({
      body: {
        items: [
          {
            code: 'USD',
            name: 'US Dollar',
            symbol: '$',
            decimals: 9,
            minor_digits: 2,
            kind: 'FIAT',
            settlement_enabled: true,
            fiat_payment_enabled: true,
            created_at: '2026-12-01T00:00:00.000Z',
          },
        ],
      },
    }))
  })

  it('symptom: P0 EditApiKeyDialog sets step=1 on datetime-local expiry input so second-precision timestamps remain valid', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    const screen = await render(
      <QueryClientProvider client={queryClient}>
        <EditApiKeyDialog
          apiKey={testKey}
          orgCurrency='USD'
          onClose={vi.fn()}
        />
      </QueryClientProvider>
    )

    const expiryInput = screen.getByLabelText('过期时间（可选）')
    expect(expiryInput.element().getAttribute('step')).toBe('1')
  })
})
