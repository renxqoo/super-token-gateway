import { adminServer, testSession } from '@/test-utils/admin-server'
import { pricingTemplate } from '@/test-utils/pricing-template'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { type PricingTemplate } from '@/api/catalog'
import { useAuthStore } from '@/stores/auth-store'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

const rate = { numerator: '1', denominator: '1' }

async function editTemplate(template: Partial<PricingTemplate>) {
  adminServer.on('GET /pricing-templates', () => ({
    body: {
      items: [
        pricingTemplate({
          id: '20000000-0000-4000-8000-000000000001',
          name: '客户价',
          side: 'CUSTOMER',
          ...template,
        }),
      ],
    },
  }))
  const { screen } = await renderApp('/pricing-templates')
  await userEvent.click(screen.getByRole('button', { name: '更多操作' }))
  await userEvent.click(screen.getByRole('menuitem', { name: '编辑' }))
  await expect.element(screen.getByLabelText('模板名称')).toHaveValue('客户价')
  return screen
}

describe('reservation ceilings that the gateway requires', () => {
  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
  })

  it.each<[string, Partial<PricingTemplate>, string]>([
    [
      'output tokens without a ceiling',
      { rates: { input_tokens: rate, output_tokens: rate } },
      'output_tokens',
    ],
    [
      'output tokens with a zero ceiling',
      { rates: { output_tokens: rate }, ceilings: { output_tokens: '0' } },
      'output_tokens',
    ],
    [
      'requests without a ceiling',
      { basis: 'REQUEST_COMPLETION', rates: { requests: rate } },
      'requests',
    ],
    [
      'characters without a ceiling when charging by input characters',
      { basis: 'INPUT_CHARACTERS', rates: { characters: rate } },
      'characters',
    ],
  ])('warns about %s', async (_, template, dimension) => {
    const screen = await editTemplate(template)
    await expect
      .element(screen.getByRole('alert'))
      .toHaveTextContent(`${dimension} 没有填写预扣用量上限`)
  })

  it.each<[string, Partial<PricingTemplate>]>([
    [
      'every required ceiling is set',
      {
        rates: { requests: rate, output_tokens: rate },
        ceilings: { requests: '1', output_tokens: '10' },
      },
    ],
    [
      'only input tokens are charged',
      { rates: { input_tokens: rate }, ceilings: {} },
    ],
    [
      'characters are charged from provider usage',
      { rates: { characters: rate }, ceilings: {} },
    ],
  ])('shows no warning when %s', async (_, template) => {
    const screen = await editTemplate(template)
    await expect.element(screen.getByRole('alert')).not.toBeInTheDocument()
  })
})
