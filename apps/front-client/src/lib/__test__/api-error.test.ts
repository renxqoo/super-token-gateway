import { AxiosError, type AxiosResponse } from 'axios'
import { describe, expect, it } from 'vitest'
import { describeError, getFieldErrors } from '../api-error'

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

  it('localizes structured Zod v4 validation issues and extracts field errors', () => {
    const validationErr = httpError(400, {
      error: {
        code: 'validation_error',
        message: 'Invalid request body',
        details: {
          issues: [
            { path: ['email'], code: 'invalid_format', format: 'email' },
            {
              path: ['new_password'],
              code: 'too_small',
              origin: 'string',
              minimum: 8,
              inclusive: true,
            },
            {
              path: ['max_concurrency'],
              code: 'invalid_type',
              expected: 'number',
            },
          ],
        },
      },
    })

    const info = describeError(validationErr)
    expect(info.code).toBe('validation_error')
    expect(info.outcomeUnknown).toBe(false)
    expect(info.message).toBe(
      '提交参数校验未通过：邮箱：邮箱格式不正确；新密码：长度不能少于 8 个字符；最大并发数：请填写有效数字'
    )

    expect(getFieldErrors(validationErr)).toEqual({
      email: ['邮箱：邮箱格式不正确'],
      new_password: ['新密码：长度不能少于 8 个字符'],
      max_concurrency: ['最大并发数：请填写有效数字'],
    })
  })

  it('parses JSON error bodies returned as raw text when responseType is text', () => {
    const textError = httpError(
      403,
      JSON.stringify({
        error: {
          code: 'forbidden',
          message: 'Organization role required',
        },
      })
    )
    const info = describeError(textError)
    expect(info.status).toBe(403)
    expect(info.code).toBe('forbidden')
    expect(info.message).toBe('当前组织权限不足')
    expect(info.outcomeUnknown).toBe(false)
  })

  it('marks 503 mail_unavailable as deterministic outcomeUnknown false while other 5xx stay true', () => {
    const mailDown = describeError(
      httpError(503, {
        error: {
          code: 'mail_unavailable',
          message: 'SMTP relay disabled',
        },
      })
    )
    expect(mailDown.status).toBe(503)
    expect(mailDown.code).toBe('mail_unavailable')
    expect(mailDown.message).toBe('邮件服务暂不可用')
    expect(mailDown.outcomeUnknown).toBe(false)

    const serverErr = describeError(
      httpError(500, {
        error: {
          code: 'internal_error',
          message: 'Unexpected error',
        },
      })
    )
    expect(serverErr.outcomeUnknown).toBe(true)
  })
})
