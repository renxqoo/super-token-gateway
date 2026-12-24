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
})
