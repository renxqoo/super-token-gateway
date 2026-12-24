import { adminServer, testSession } from '@/test-utils/admin-server'
import { renderApp } from '@/test-utils/render-app'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { type AdminMailJobRecord } from '@/api/ops'
import { useAuthStore } from '@/stores/auth-store'
import {
  filterMailJobs,
  formatMailJobError,
  resolveMailJobCategory,
  resolveMailJobTemplateQuery,
} from '../mail-job-helpers'

vi.mock('@/api/client', async () => {
  const { http } = await import('@/test-utils/admin-server')
  return { http }
})

function buildSampleJobs(): AdminMailJobRecord[] {
  return [
    {
      id: '11111111-1111-4111-8111-111111111101',
      recipient_email: 'activate@example.test',
      template: 'PASSWORD_RESET',
      subject: 'Activate your Super Token Gateway account (Acme)',
      payload: {
        purpose: 'ACCOUNT_ACTIVATION',
        organization_name: 'Acme',
        reset_token: '[redacted]',
      },
      status: 'FAILED',
      attempts: 5,
      next_attempt_at: '2026-12-23T15:48:00.000Z',
      last_error: 'smtp_not_configured',
      created_at: '2026-12-23T15:45:00.000Z',
      sent_at: null,
    },
    {
      id: '11111111-1111-4111-8111-111111111102',
      recipient_email: 'reset@example.test',
      template: 'PASSWORD_RESET',
      subject: 'Reset your Super Token Gateway password',
      payload: {
        purpose: 'PASSWORD_RESET',
        reset_token: '[redacted]',
      },
      status: 'SENT',
      attempts: 1,
      next_attempt_at: '2026-12-23T14:00:00.000Z',
      last_error: null,
      created_at: '2026-12-23T14:00:00.000Z',
      sent_at: '2026-12-23T14:00:05.000Z',
    },
    {
      id: '11111111-1111-4111-8111-111111111103',
      recipient_email: 'member@example.test',
      template: 'ORG_INVITE',
      subject: 'Invitation to join Acme on Super Token Gateway',
      payload: {
        organization_name: 'Acme',
        role: 'MEMBER',
        invite_token: '[redacted]',
      },
      status: 'PENDING',
      attempts: 0,
      next_attempt_at: '2026-12-23T16:00:00.000Z',
      last_error: null,
      created_at: '2026-12-23T16:00:00.000Z',
      sent_at: null,
    },
    {
      id: '11111111-1111-4111-8111-111111111104',
      recipient_email: 'verify@example.test',
      template: 'ALERT',
      subject: 'Verify your Super Token Gateway email',
      payload: {
        kind: 'EMAIL_VERIFY',
        verify_token: '[redacted]',
      },
      status: 'SENT',
      attempts: 1,
      next_attempt_at: '2026-12-23T13:00:00.000Z',
      last_error: null,
      created_at: '2026-12-23T13:00:00.000Z',
      sent_at: '2026-12-23T13:00:02.000Z',
    },
    {
      id: '11111111-1111-4111-8111-111111111105',
      recipient_email: 'billing@example.test',
      template: 'ALERT',
      subject: '[Super Token Gateway] LOW_BALANCE alert',
      payload: {
        kind: 'LOW_BALANCE',
        currency: 'USD',
      },
      status: 'FAILED',
      attempts: 5,
      next_attempt_at: '2026-12-23T12:00:00.000Z',
      last_error: 'ECONNREFUSED 127.0.0.1:587',
      created_at: '2026-12-23T12:00:00.000Z',
      sent_at: null,
    },
  ]
}

describe('mail-job-helpers', () => {
  it('classifies all five business categories accurately from template, payload, and activation subject', () => {
    const jobs = buildSampleJobs()
    expect(jobs.map((job) => resolveMailJobCategory(job))).toEqual([
      'ACCOUNT_ACTIVATION',
      'PASSWORD_RESET',
      'ORG_INVITE',
      'EMAIL_VERIFY',
      'ALERT',
    ])
    expect(
      resolveMailJobCategory({
        template: 'ACCOUNT_ACTIVATION',
        subject: 'Welcome',
        payload: {},
      })
    ).toBe('ACCOUNT_ACTIVATION')
    expect(
      resolveMailJobCategory({
        template: 'EMAIL_VERIFY',
        subject: 'Verify email',
        payload: {},
      })
    ).toBe('EMAIL_VERIFY')
    expect(
      resolveMailJobCategory({
        template: 'PASSWORD_RESET',
        subject: 'Activate your account',
        payload: {},
      })
    ).toBe('ACCOUNT_ACTIVATION')
    expect(
      resolveMailJobCategory({
        template: 'PASSWORD_RESET',
        subject: '请激活您的账号',
        payload: {},
      })
    ).toBe('ACCOUNT_ACTIVATION')
  })

  it('maps category filters to backend template query parameters and filters accurately', () => {
    expect(resolveMailJobTemplateQuery('ALL')).toBeUndefined()
    expect(resolveMailJobTemplateQuery('ACCOUNT_ACTIVATION')).toBe(
      'ACCOUNT_ACTIVATION'
    )
    expect(resolveMailJobTemplateQuery('PASSWORD_RESET')).toBe('PASSWORD_RESET')
    expect(resolveMailJobTemplateQuery('ORG_INVITE')).toBe('ORG_INVITE')
    expect(resolveMailJobTemplateQuery('EMAIL_VERIFY')).toBe('EMAIL_VERIFY')
    expect(resolveMailJobTemplateQuery('ALERT')).toBe('ALERT')

    const jobs = buildSampleJobs()
    expect(
      filterMailJobs(jobs, 'ACCOUNT_ACTIVATION', '').map((j) => j.id)
    ).toEqual(['11111111-1111-4111-8111-111111111101'])
    expect(filterMailJobs(jobs, 'EMAIL_VERIFY', '').map((j) => j.id)).toEqual([
      '11111111-1111-4111-8111-111111111104',
    ])
    expect(
      filterMailJobs(jobs, 'ALL', 'econnrefused').map((j) => j.id)
    ).toEqual(['11111111-1111-4111-8111-111111111105'])
  })

  it('formats smtp_not_configured into an actionable Chinese hint while preserving raw errors', () => {
    expect(formatMailJobError(null)).toBeNull()
    expect(formatMailJobError('smtp_not_configured')).toContain(
      '未配置或未启用 SMTP'
    )
    expect(formatMailJobError('TLS handshake failed')).toBe(
      'TLS handshake failed'
    )
  })
})

describe('MailJobsPage & MailSettingsPage separation', () => {
  beforeEach(() => {
    adminServer.reset()
    useAuthStore.getState().setSession(testSession)
  })

  it('renders categorized mail jobs, filters, inspects detail, retries failed job, and links cleanly with /settings/mail', async () => {
    let jobs = buildSampleJobs()

    adminServer.on('GET /mail-jobs', ({ params }) => {
      const filtered = jobs.filter((job) => {
        if (params.status && job.status !== params.status) return false
        if (params.template && job.template !== params.template) return false
        return true
      })
      return { body: { items: filtered } }
    })

    adminServer.on(
      'POST /mail-jobs/11111111-1111-4111-8111-111111111101/retry',
      () => {
        jobs = jobs.map((job) =>
          job.id === '11111111-1111-4111-8111-111111111101'
            ? {
                ...job,
                status: 'PENDING' as const,
                attempts: 0,
                last_error: null,
              }
            : job
        )
        return {
          body: {
            mail_job: jobs[0]!,
          },
        }
      }
    )

    adminServer.on('GET /settings', () => ({
      body: {
        settings: {
          smtp_enabled: false,
          smtp_host: '',
          smtp_port: 587,
          smtp_user: '',
          smtp_from: '',
          smtp_secure: false,
          smtp_pass_configured: false,
        },
      },
    }))

    const { screen } = await renderApp('/mail-jobs')

    await expect
      .element(screen.getByText('activate@example.test'))
      .toBeVisible()
    await expect
      .element(screen.getByText('账号激活', { exact: true }))
      .toBeVisible()
    await expect
      .element(screen.getByText('客户首次激活邮件', { exact: true }))
      .toBeVisible()
    await expect
      .element(screen.getByText('安全密码重置邮件', { exact: true }))
      .toBeVisible()
    await expect.element(screen.getByText('排队中').first()).toBeVisible()
    expect(screen.getByText('PENDING', { exact: true }).query()).toBeNull()
    expect(
      screen.getByText('PASSWORD_RESET', { exact: true }).query()
    ).toBeNull()
    expect(
      screen.getByRole('combobox', { name: '筛选投递状态' }).query()
    ).toBeNull()
    await expect
      .element(screen.getByText('密码重置', { exact: true }))
      .toBeVisible()
    await expect
      .element(screen.getByText('团队邀请', { exact: true }))
      .toBeVisible()
    await expect
      .element(screen.getByText('邮箱验证', { exact: true }))
      .toBeVisible()
    await expect
      .element(screen.getByText('余额 / 消费告警', { exact: true }))
      .toBeVisible()
    await expect
      .element(screen.getByText(/存在因未启用或未配置 SMTP 导致的投递失败记录/))
      .toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: '详情' }).first())
    await expect.element(screen.getByText('邮件投递详情')).toBeVisible()
    await expect.element(screen.getByText(/ACCOUNT_ACTIVATION/)).toBeVisible()
    await userEvent.keyboard('{Escape}')

    await userEvent.click(screen.getByRole('button', { name: '重试' }).first())
    await vi.waitFor(() =>
      expect(
        adminServer.requestsTo(
          'POST /mail-jobs/11111111-1111-4111-8111-111111111101/retry'
        )
      ).toHaveLength(1)
    )

    await userEvent.fill(
      screen.getByPlaceholder('按收件人邮箱、主题或错误信息筛选…'),
      'verify@example.test'
    )
    await expect.element(screen.getByText('verify@example.test')).toBeVisible()
    expect(screen.getByText('billing@example.test').query()).toBeNull()

    const mailJobRequestCountBeforeNav =
      adminServer.requestsTo('GET /mail-jobs').length

    await userEvent.click(
      screen.getByRole('link', { name: 'SMTP 邮件配置' }).first()
    )
    await expect.element(screen.getByLabelText('SMTP 主机')).toBeVisible()
    await expect
      .element(screen.getByRole('link', { name: '查看投递日志' }))
      .toBeVisible()
    expect(screen.getByText('邮件投递队列').query()).toBeNull()
    expect(adminServer.requestsTo('GET /mail-jobs')).toHaveLength(
      mailJobRequestCountBeforeNav
    )
  })
})
