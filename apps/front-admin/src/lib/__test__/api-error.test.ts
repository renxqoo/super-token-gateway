import { AxiosError, type AxiosResponse } from 'axios'
import { describe, expect, it } from 'vitest'
import { describeError } from '../api-error'

function httpError(
  status: number,
  data: unknown,
  headers?: Record<string, string>
) {
  return new AxiosError('failed', undefined, undefined, null, {
    status,
    data,
    headers: headers ?? {},
  } as AxiosResponse)
}

describe('describeError', () => {
  it('treats a missing response as an unknown outcome', () => {
    expect(describeError(new AxiosError('offline'))).toMatchObject({
      status: null,
      outcomeUnknown: true,
    })
  })

  it.each([
    [409, false],
    [422, false],
    [500, true],
    [503, true],
  ])('reports HTTP %i with outcomeUnknown=%s', (status, outcomeUnknown) => {
    const error = httpError(status, {
      error: { code: 'some_code', message: 'details' },
    })

    expect(describeError(error)).toEqual({
      status,
      code: 'some_code',
      message: 'details',
      outcomeUnknown,
    })
  })

  it('does not warn about an unknown outcome when mail is rejected before any write', () => {
    const error = httpError(503, {
      error: { code: 'mail_unavailable', message: 'not configured' },
    })

    expect(describeError(error).outcomeUnknown).toBe(false)
  })

  it('falls back to the status when a proxy returns HTML', () => {
    expect(describeError(httpError(502, '<html></html>'))).toMatchObject({
      code: null,
      message: '请求失败（HTTP 502）',
      outcomeUnknown: true,
    })
  })

  it('formats field-level 400 validation_error details into localized Chinese without leaking raw regex', () => {
    const arrayIssues = describeError(
      httpError(400, {
        error: {
          code: 'validation_error',
          message: 'Validation failed',
          details: [
            { path: ['spend_limit_window'], message: 'Invalid option' },
            { path: ['rpm_limit'], message: 'Must be >= 1' },
          ],
        },
      })
    )
    expect(arrayIssues.message).toBe(
      '提交参数校验未通过：消费限额周期：选项不在允许范围内；RPM 限流：数值不能小于 1'
    )
    expect(arrayIssues.details).toEqual({
      issues: [
        { path: ['spend_limit_window'], message: 'Invalid option' },
        { path: ['rpm_limit'], message: 'Must be >= 1' },
      ],
    })

    const mapDetails = describeError(
      httpError(400, {
        error: {
          code: 'validation_error',
          message: 'Validation failed',
          details: { email: 'Invalid email address' },
        },
      })
    )
    expect(mapDetails.message).toBe('提交参数校验未通过：邮箱：邮箱格式不正确')

    const consoleMessage = describeError(
      httpError(400, {
        error: {
          code: 'validation_error',
          message: 'slug: Invalid string: must match pattern /^[a-z0-9-]+$/',
        },
      })
    )
    expect(consoleMessage.message).toBe(
      '提交参数校验未通过：唯一标识（Slug）：格式不符合要求'
    )

    const genericMessage = describeError(
      httpError(400, {
        error: {
          code: 'validation_error',
          message: 'Validation failed',
        },
      })
    )
    expect(genericMessage.message).toBe('提交参数校验未通过')
  })

  it('maps rate_limit_exceeded with retry_after_sec and Stage 2 security error codes', () => {
    const rateLimited = describeError(
      httpError(429, {
        error: {
          code: 'rate_limit_exceeded',
          message: 'Too many requests',
          details: { retry_after_sec: 42 },
        },
      })
    )
    expect(rateLimited.message).toBe('请求过于频繁，请 42 秒后重试')
    expect(rateLimited.outcomeUnknown).toBe(false)

    const rateLimitedFallback = describeError(
      httpError(429, {
        error: {
          code: 'rate_limit_exceeded',
          message: 'Too many requests',
        },
      })
    )
    expect(rateLimitedFallback.message).toBe('请求过于频繁，请稍后重试')

    expect(
      describeError(
        httpError(409, {
          error: { code: 'last_super_admin', message: 'Cannot remove last' },
        })
      ).message
    ).toContain('最后一个超级管理员')

    expect(
      describeError(
        httpError(403, {
          error: {
            code: 'invalid_bootstrap_token',
            message: 'Invalid token',
          },
        })
      ).message
    ).toContain('ADMIN_BOOTSTRAP_TOKEN')

    expect(
      describeError(
        httpError(409, {
          error: { code: 'api_key_revoked', message: 'Key revoked' },
        })
      ).message
    ).toContain('永久吊销')
  })

  it('localizes all extended domain error codes cleanly', () => {
    const codes = [
      'email_verification_required',
      'api_key_disabled_by_platform_admin',
      'email_already_registered',
      'rate_limit_exceeded',
      'invalid_reset_token',
      'reset_token_expired',
      'invalid_verify_token',
      'verify_token_expired',
      'email_already_verified',
      'already_member',
      'invitation_already_pending',
      'cannot_unlink_last_login_method',
      'member_key_creation_disabled',
      'member_suspended',
      'cannot_suspend_self',
      'slug_already_taken',
      'self_referral_forbidden',
      'subscription_not_active',
      'subscription_not_found',
      'async_task_not_cancellable',
      'cannot_demote_sole_owner',
      'cannot_remove_sole_owner',
      'invoice_already_void',
      'invoice_not_found',
      'mail_already_sent',
      'mail_job_not_found',
      'redeem_code_already_expired',
      'max_uses_below_used_count',
      'user_disabled',
      'ip_allowlist_empty',
      'transaction_not_found',
      'override_not_found',
    ]
    for (const code of codes) {
      const info = describeError(
        httpError(400, { error: { code, message: 'raw english fallback' } })
      )
      expect(info.message, code).not.toBe('raw english fallback')
      expect(info.message, code).toMatch(/[\u4e00-\u9fff]/)
    }
  })
})
