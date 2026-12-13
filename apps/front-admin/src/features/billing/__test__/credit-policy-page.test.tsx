import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

const indebtedAccountId = '50000000-0000-4000-8000-000000000010'

describe('credit policy page per-currency defaults', () => {
  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
  })

  it('previews per-currency lowering and applies PIN_INDEBTED_AS_CUSTOM with pin_billing_account_ids', async () => {
    const requests: Record<string, unknown>[] = []
    adminServer.on('GET /finance/credit-policy/defaults', () => ({
      body: {
        scale: 18,
        items: [
          {
            currency: 'USD',
            default_credit_limit_atoms: '5000000000000000000',
            default_credit_limit_decimal: '5.000000000000000000',
            default_wallet_policy: 'GIFT_FIRST',
            debt_policy: 'APPLY_AND_FREEZE',
            revision: 3,
            inherit_account_count: 2,
            custom_account_count: 1,
            enterprise_account_count: 0,
            pending_sync_count: 0,
            conflict_count: 0,
            updated_by: null,
            updated_at: '2026-12-05T00:00:00.000Z',
          },
          {
            currency: 'CNY',
            default_credit_limit_atoms: '0',
            default_credit_limit_decimal: '0.000000000000000000',
            default_wallet_policy: 'GIFT_FIRST',
            debt_policy: 'APPLY_AND_FREEZE',
            revision: 1,
            inherit_account_count: 1,
            custom_account_count: 0,
            enterprise_account_count: 1,
            pending_sync_count: 0,
            conflict_count: 0,
            updated_by: null,
            updated_at: '2026-12-05T00:00:00.000Z',
          },
        ],
      },
    }))
    adminServer.on('PUT /finance/credit-policy/defaults/USD', ({ body }) => {
      const payload = body as Record<string, unknown>
      requests.push(payload)
      if (payload.dry_run) {
        return {
          body: {
            dry_run: true,
            currency: 'USD',
            default_credit_limit_atoms: '1000000000000000000',
            default_credit_limit_decimal: '1.000000000000000000',
            default_wallet_policy: 'GIFT_FIRST',
            debt_policy: payload.debt_policy ?? 'APPLY_AND_FREEZE',
            revision: 3,
            matched_inherit_count: 2,
            skipped_custom_count: 1,
            skipped_enterprise_count: 0,
            will_adopt_custom_count: 0,
            will_freeze_count: 1,
            is_lowering: true,
            pin_eligible_count: 1,
            conflict_count: 0,
            failed_count: 0,
            items: [
              {
                billing_account_id: indebtedAccountId,
                org_id: '50000000-0000-4000-8000-000000000099',
                name: 'Indebted Account',
                currency: 'USD',
                current_credit_limit_atoms: '5000000000000000000',
                next_credit_limit_atoms: '1000000000000000000',
                current_debt_atoms: '3000000000000000000',
                current_policy: 'GIFT_FIRST',
                next_policy: 'GIFT_FIRST',
                will_freeze: true,
                pinned_credit_limit_atoms: '5000000000000000000',
                pin_eligible: true,
                will_freeze_if_pinned: false,
                action: 'UPDATE',
              },
            ],
          },
        }
      }
      return {
        body: {
          dry_run: false,
          currency: 'USD',
          default_credit_limit_atoms: '1000000000000000000',
          default_credit_limit_decimal: '1.000000000000000000',
          default_wallet_policy: 'GIFT_FIRST',
          debt_policy: payload.debt_policy,
          revision: 4,
          synced_count: 1,
          updated_count: 1,
          pinned_custom_count: 1,
          conflict_count: 0,
          failed_count: 0,
          pending_count: 0,
          items: [],
        },
      }
    })

    const { screen } = await renderApp('/credit-policy')
    await expect.element(screen.getByText('跟随默认 2')).toBeVisible()
    await expect.element(screen.getByText('个人配置 1')).toBeVisible()
    await expect.element(screen.getByText('企业 1')).toBeVisible()

    const limitInput = screen.getByLabelText('默认信用额度')
    await userEvent.clear(limitInput)
    await userEvent.fill(limitInput, '1')
    await userEvent.fill(
      screen.getByLabelText('变更原因（下调必填）'),
      'Tighten default'
    )
    await userEvent.click(screen.getByRole('button', { name: '预览影响范围' }))

    await expect
      .element(screen.getByText('存在 1 个欠款超过新默认额度的跟随账户'))
      .toBeVisible()
    await expect
      .element(screen.getByText('欠款超过生效额度，将冻结'))
      .toBeVisible()
    await userEvent.click(
      screen.getByRole('button', {
        name: '仅将当前欠款超额账户转为个人固定额度，其余跟随新默认值',
      })
    )
    await expect
      .element(screen.getByText('欠款超额，锁定为个人额度'))
      .toBeVisible()
    await userEvent.click(
      screen.getByRole('button', { name: '确认并应用平台默认策略' })
    )
    await userEvent.click(screen.getByRole('button', { name: '确认应用' }))

    await expect.poll(() => requests.length).toBe(2)
    expect(requests[0]).toMatchObject({
      dry_run: true,
      default_credit_limit_decimal: '1',
      expected_revision: 3,
      reason: 'Tighten default',
    })
    expect(requests[1]).toMatchObject({
      dry_run: false,
      default_credit_limit_decimal: '1',
      expected_revision: 3,
      debt_policy: 'PIN_INDEBTED_AS_CUSTOM',
      pin_billing_account_ids: [indebtedAccountId],
      reason: 'Tighten default',
    })
  })
  it.each(['APPLY_AND_FREEZE', 'PIN_INDEBTED_AS_CUSTOM'] as const)(
    'uses the server debt rule %s when the limit does not decrease',
    async (rule) => {
      const config = {
        currency: 'USD',
        default_credit_limit_atoms: '5000000000000000000',
        default_credit_limit_decimal: '5.000000000000000000',
        default_wallet_policy: 'GIFT_FIRST',
        debt_policy: 'PIN_INDEBTED_AS_CUSTOM',
        revision: 3,
      }
      const requests: Record<string, unknown>[] = []
      adminServer.on('GET /finance/credit-policy/defaults', () => ({
        body: {
          items: [
            {
              ...config,
              inherit_account_count: 1,
              custom_account_count: 0,
              enterprise_account_count: 0,
              pending_sync_count: 0,
              conflict_count: 0,
            },
          ],
        },
      }))
      adminServer.on('PUT /finance/credit-policy/defaults/USD', ({ body }) => {
        const payload = body as Record<string, unknown>
        requests.push(payload)
        return {
          body: {
            ...config,
            debt_policy: rule,
            dry_run: payload.dry_run,
            is_lowering: false,
            pin_eligible_count: 1,
            conflict_count: 0,
            failed_count: 0,
            items: [
              {
                billing_account_id: indebtedAccountId,
                org_id: '50000000-0000-4000-8000-000000000099',
                name: 'Indebted account',
                currency: 'USD',
                current_credit_limit_atoms: '8000000000000000000',
                next_credit_limit_atoms: config.default_credit_limit_atoms,
                pinned_credit_limit_atoms: '8000000000000000000',
                current_debt_atoms: '6000000000000000000',
                pin_eligible: true,
                will_freeze_if_pinned: false,
                will_freeze: rule === 'APPLY_AND_FREEZE',
                action: rule === 'APPLY_AND_FREEZE' ? 'UPDATE' : 'PIN_CUSTOM',
              },
            ],
          },
        }
      })
      const { screen } = await renderApp('/credit-policy')
      await userEvent.click(
        screen.getByRole('button', { name: '预览影响范围' })
      )
      await expect
        .element(
          screen.getByText(
            rule === 'APPLY_AND_FREEZE'
              ? '欠款超过生效额度，将冻结'
              : '欠款超额，锁定为个人额度'
          )
        )
        .toBeVisible()
      await expect
        .element(
          screen.getByRole('button', {
            name: '仅将当前欠款超额账户转为个人固定额度，其余跟随新默认值',
          })
        )
        .not.toBeInTheDocument()
      await userEvent.click(
        screen.getByRole('button', { name: '确认并应用平台默认策略' })
      )
      await userEvent.click(screen.getByRole('button', { name: '确认应用' }))
      await expect.poll(() => requests[1]?.debt_policy).toBe(rule)
    }
  )

  it('symptom: credit policy defaults allows editing POINTS and sends a failing fiat-only request', async () => {
    adminServer.on('GET /currencies', () => ({
      body: {
        items: [{ code: 'USD', name: '美元', symbol: '$', minor_digits: 2 }],
      },
    }))
    adminServer.on('GET /billing-accounts', () => ({
      body: {
        items: [
          {
            id: '50000000-0000-4000-8000-000000000022',
            name: 'Points Account',
            currency: 'POINTS',
          },
        ],
        total: 1,
        limit: 200,
        offset: 0,
      },
    }))
    adminServer.on('GET /finance/credit-policy/defaults', () => ({
      body: {
        scale: 18,
        items: [
          {
            currency: 'POINTS',
            default_credit_limit_atoms: '0',
            default_credit_limit_decimal: '0',
            default_wallet_policy: 'GIFT_FIRST',
            debt_policy: 'APPLY_AND_FREEZE',
            revision: 0,
            inherit_account_count: 1,
            custom_account_count: 0,
            enterprise_account_count: 0,
            pending_sync_count: 0,
            conflict_count: 0,
            updated_by: null,
            updated_at: null,
          },
          {
            currency: 'USD',
            default_credit_limit_atoms: '0',
            default_credit_limit_decimal: '0',
            default_wallet_policy: 'GIFT_FIRST',
            debt_policy: 'APPLY_AND_FREEZE',
            revision: 1,
            inherit_account_count: 0,
            custom_account_count: 0,
            enterprise_account_count: 0,
            pending_sync_count: 0,
            conflict_count: 0,
            updated_by: null,
            updated_at: '2026-12-08T00:00:00.000Z',
          },
        ],
      },
    }))

    const { screen } = await renderApp('/credit-policy')
    const pointsRow = screen.getByRole('row', { name: /POINTS/ })
    await expect.element(pointsRow.getByText('积分不支持授信')).toBeVisible()
    expect(pointsRow.getByRole('button', { name: '编辑' }).query()).toBeNull()

    await userEvent.click(screen.getByLabelText('币种代码', { exact: true }))
    expect(
      screen.getByRole('option', { name: /积分|POINTS/ }).query()
    ).toBeNull()
    await userEvent.keyboard('{Escape}')

    await userEvent.click(
      screen.getByLabelText('按币种筛选（选填）', { exact: true })
    )
    expect(
      screen.getByRole('option', { name: /积分|POINTS/ }).query()
    ).toBeNull()
  })
})

it('previews and publishes multiple operations and channels in one supplier reservation rule', async () => {
  adminServer.reset()
  useAuthStore.getState().setSession(testSession)
  const writes: Array<Record<string, unknown>> = []
  const accountId = '50000000-0000-4000-8000-000000000020'
  const openaiId = '50000000-0000-4000-8000-000000000021'
  const anthropicId = '50000000-0000-4000-8000-000000000022'
  adminServer.on('GET /channels', () => ({
    body: {
      total: 2,
      items: [
        { id: openaiId, name: 'DeepSeek · OpenAI', accountId },
        { id: anthropicId, name: 'DeepSeek · Anthropic', accountId },
      ],
    },
  }))
  adminServer.on('GET /finance/credit-policy/defaults', () => ({
    body: { scale: 18, items: [] },
  }))
  adminServer.on('GET /finance/credit-policy/request-reservation', () => ({
    body: { revision: 0, default_policy: { mode: 'STRICT' }, rules: [] },
  }))
  adminServer.on(
    'PUT /finance/credit-policy/request-reservation',
    ({ body }) => {
      const payload = body as {
        rules: { id: string }[]
        default_policy: unknown
        dry_run: boolean
      }
      writes.push(payload)
      return {
        body: {
          policy: {
            revision: 1,
            default_policy: payload.default_policy,
            rules: payload.rules,
          },
          billing_account_count: 5,
          scopes: [
            {
              id: payload.rules[0]?.id,
              billing_account_count: 5,
              route_count: 2,
              channel_count: 2,
            },
          ],
        },
      }
    }
  )
  const { screen } = await renderApp('/credit-policy')
  await userEvent.click(screen.getByRole('button', { name: '添加规则' }))
  await userEvent.fill(screen.getByLabelText('规则名称'), '对话试点')
  await userEvent.click(screen.getByRole('button', { name: 'API 操作' }))
  await userEvent.click(
    screen.getByRole('option', { name: 'chat', exact: true })
  )
  await userEvent.click(
    screen.getByRole('option', { name: 'responses', exact: true })
  )
  await userEvent.click(
    screen.getByRole('option', { name: 'messages', exact: true })
  )
  await userEvent.keyboard('{Escape}')
  await expect
    .element(screen.getByRole('button', { name: '移除 chat' }))
    .toBeVisible()
  await expect
    .element(screen.getByRole('button', { name: '移除 messages' }))
    .toBeVisible()
  await userEvent.click(
    screen.getByRole('button', { name: '渠道', exact: true })
  )
  await userEvent.click(
    screen.getByRole('option', { name: 'DeepSeek · OpenAI' })
  )
  await userEvent.click(
    screen.getByRole('option', { name: 'DeepSeek · Anthropic' })
  )
  await userEvent.keyboard('{Escape}')
  await expect
    .element(screen.getByRole('button', { name: '移除 DeepSeek · Anthropic' }))
    .toBeVisible()
  await userEvent.click(
    screen.getByRole('button', { name: '预扣模式', exact: true }).last()
  )
  await userEvent.click(
    screen.getByRole('option', { name: '常规模式 · 允许缩短输出' })
  )
  await userEvent.click(screen.getByRole('button', { name: '允许降额的条件' }))
  await userEvent.click(
    screen.getByRole('option', { name: '上游资金不足时', exact: true })
  )
  await userEvent.fill(
    screen.getByLabelText('降额后输出上限（Token，可选）'),
    '16384'
  )
  await userEvent.fill(
    screen.getByLabelText('变更原因', { exact: true }),
    '先试点对话'
  )
  await userEvent.click(
    screen.getByRole('checkbox', {
      name: '纯文本未指定上限时适配剩余窗口，显式超窗时提前拒绝',
    })
  )
  const save = screen.getByRole('button', { name: '保存请求预扣策略' })
  await expect.element(save).toBeDisabled()
  await userEvent.click(
    screen.getByRole('button', { name: '预览影响', exact: true })
  )
  await expect
    .element(screen.getByText('对话试点 · 5 个账户 · 2 条路由 · 2 个渠道'))
    .toBeVisible()
  await userEvent.click(save)
  await expect.poll(() => writes.length).toBe(2)
  expect(writes.map((write) => write.dry_run)).toEqual([true, false])
  expect(writes[0]).toMatchObject({
    rules: [
      {
        scope: {
          operation: ['chat', 'responses', 'messages'],
          channel_id: [openaiId, anthropicId],
        },
      },
    ],
  })
  expect(writes[1]).toMatchObject({
    expected_revision: 0,
    default_policy: { mode: 'STRICT' },
    reason: '先试点对话',
    rules: [
      {
        name: '对话试点',
        scope: {
          operation: ['chat', 'responses', 'messages'],
          channel_id: [openaiId, anthropicId],
        },
        policy: {
          mode: 'REGULAR',
          trigger: 'SUPPLIER',
          max_clamped_output_tokens: 16384,
          fit_omitted_output_to_context: true,
        },
      },
    ],
  })
})

it('keeps selected channels when the upstream account is chosen before the channel list loads', async () => {
  adminServer.reset()
  useAuthStore.getState().setSession(testSession)
  const accountId = '50000000-0000-4000-8000-000000000030'
  const first = '50000000-0000-4000-8000-000000000031'
  const second = '50000000-0000-4000-8000-000000000032'
  let releaseChannels!: () => void
  const pending = new Promise<void>((resolve) => {
    releaseChannels = resolve
  })
  const writes: unknown[] = []
  const initial = {
    revision: 1,
    default_policy: { mode: 'STRICT' },
    rules: [
      {
        id: '50000000-0000-4000-8000-000000000033',
        name: '选定渠道',
        scope: { channel_id: [first, second] },
        policy: { mode: 'STRICT' },
      },
    ],
  }
  adminServer.on('GET /finance/credit-policy/defaults', () => ({
    body: { scale: 18, items: [] },
  }))
  adminServer.on('GET /finance/credit-policy/request-reservation', () => ({
    body: initial,
  }))
  adminServer.on('GET /upstream-accounts', () => ({
    body: { total: 1, items: [{ id: accountId, name: 'DeepSeek 官方' }] },
  }))
  adminServer.on('GET /channels', async () => {
    await pending
    return {
      body: {
        total: 2,
        items: [
          { id: first, name: 'OpenAI 渠道', accountId },
          { id: second, name: 'Anthropic 渠道', accountId },
        ],
      },
    }
  })
  adminServer.on(
    'PUT /finance/credit-policy/request-reservation',
    ({ body }) => {
      writes.push(body)
      return { body: { policy: initial, scopes: [], billing_account_count: 1 } }
    }
  )

  try {
    const { screen } = await renderApp('/credit-policy')
    await expect
      .element(screen.getByRole('button', { name: '渠道', exact: true }))
      .toBeDisabled()
    await userEvent.click(
      screen.getByRole('button', { name: '上游账户', exact: true })
    )
    await userEvent.click(screen.getByRole('option', { name: 'DeepSeek 官方' }))
    await userEvent.fill(
      screen.getByLabelText('变更原因', { exact: true }),
      '限定上游账户'
    )
    await userEvent.click(
      screen.getByRole('button', { name: '预览影响', exact: true })
    )
    await expect
      .poll(() => writes)
      .toMatchObject([
        {
          rules: [
            {
              scope: {
                upstream_account_id: accountId,
                channel_id: [first, second],
              },
            },
          ],
        },
      ])
  } finally {
    releaseChannels()
  }
})
