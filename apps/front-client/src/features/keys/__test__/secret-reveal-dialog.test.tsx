import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@/styles/index.css'
import { describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { BatchAllocationDialog } from '@/features/organization/allocation-dialogs'
import { SecretRevealDialog } from '../secret-reveal-dialog'

describe('SecretRevealDialog accidental close guard and datetime-local step', () => {
  it('symptom: SecretRevealDialog dismisses on Escape or outside click and discards one-time secret', async () => {
    const onClose = vi.fn()
    const screen = await render(
      <SecretRevealDialog
        created={{
          secret_key: 'sk_live_one_time_secret_token',
          api_key: {
            id: '50000000-0000-4000-8000-000000000001',
            organization_id: '20000000-0000-4000-8000-000000000001',
            created_by_user_id: '10000000-0000-4000-8000-000000000001',
            name: 'Production Secret',
            key_prefix: 'sk_live_one',
            allowed_models: null,
            rpm_limit: null,
            tpm_limit: null,
            max_concurrency: null,
            spend_limit_atoms: null,
            spend_limit_window: null,
            enabled: true,
            revoked_at: null,
            expires_at: null,
            last_used_at: null,
            created_at: '2026-12-01T00:00:00.000Z',
          },
        }}
        onClose={onClose}
      />
    )

    await expect
      .element(screen.getByText('sk_live_one_time_secret_token'))
      .toBeVisible()

    await userEvent.keyboard('{Escape}')
    expect(onClose).not.toHaveBeenCalled()
    await expect
      .element(screen.getByText('sk_live_one_time_secret_token'))
      .toBeVisible()

    document.body.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, clientX: 5, clientY: 5 })
    )
    expect(onClose).not.toHaveBeenCalled()
    await expect
      .element(screen.getByText('sk_live_one_time_secret_token'))
      .toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '我已安全保存' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('symptom: BatchAllocationDialog datetime-local input omits step=1 and rejects timestamps with seconds', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    const screen = await render(
      <QueryClientProvider client={queryClient}>
        <BatchAllocationDialog
          orgId='20000000-0000-4000-8000-000000000001'
          currency='USD'
          members={[
            {
              organization_id: '20000000-0000-4000-8000-000000000001',
              user_id: '10000000-0000-4000-8000-000000000001',
              role: 'MEMBER',
              name: 'Alice',
              email: 'alice@example.test',
              created_at: '2026-12-01T00:00:00.000Z',
            },
          ]}
          onClose={vi.fn()}
        />
      </QueryClientProvider>
    )

    const expiryInput = screen.getByLabelText('统一到期时间（选填）')
    await expect.element(expiryInput).toHaveAttribute('type', 'datetime-local')
    await expect.element(expiryInput).toHaveAttribute('step', '1')
  })
})
