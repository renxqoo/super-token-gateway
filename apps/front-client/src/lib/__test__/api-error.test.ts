import { AxiosError, type AxiosResponse } from 'axios'
import { describe, expect, it } from 'vitest'
import { describeError } from '../api-error'

function httpError(status: number, data: unknown) {
  return new AxiosError('failed', undefined, undefined, null, {
    status,
    data,
    headers: {},
  } as AxiosResponse)
}

describe('client describeError', () => {
  it('maps structured account security codes without sniffing message text', () => {
    expect(
      describeError(
        httpError(400, {
          error: {
            code: 'current_password_required',
            message: 'current_password is required when changing password',
          },
        })
      ).message
    ).toBe('修改密码时必须填写当前密码')

    expect(
      describeError(
        httpError(400, {
          error: {
            code: 'empty_profile_update',
            message: 'Provide name or new_password to update',
          },
        })
      ).message
    ).toBe('请填写名称或新密码后再保存')

    expect(
      describeError(
        httpError(401, {
          error: {
            code: 'invalid_current_password',
            message: 'Current password is incorrect',
          },
        })
      ).message
    ).toBe('当前密码不正确')

    expect(
      describeError(
        httpError(401, {
          error: {
            code: 'invalid_credentials',
            message: 'Invalid email or current password',
          },
        })
      ).message
    ).toBe('邮箱或密码错误')
  })

  it('localizes all extended domain error codes and rate_limit_exceeded retry_after_sec', () => {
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

    const rateLimited = describeError(
      httpError(429, {
        error: {
          code: 'rate_limit_exceeded',
          message: 'Too many requests',
          details: { retry_after_sec: 15 },
        },
      })
    )
    expect(rateLimited.message).toBe('请求过于频繁，请 15 秒后重试')
  })
})
