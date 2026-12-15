import { describe, expect, it } from 'vitest';
import { validateAuthInput } from '../validate-auth-input.server';

const input = { username: 'aster', password: 'private-password' };

describe('server input validation', () => {
  it('keeps unchanged credential fields for registration and leaves wire mapping to the API', () => {
    expect(
      validateAuthInput(
        {
          username: 'ASTER',
          password: '  private-password  ',
          role: 'admin',
        },
        'register',
      ),
    ).toEqual({
      ok: true,
      data: {
        username: 'ASTER',
        password: '  private-password  ',
      },
    });
  });
  it('accepts the registration username and multibyte password maxima', () => {
    const valid = { username: 'a'.repeat(20), password: '\u{1f642}'.repeat(32) };
    expect(validateAuthInput(valid, 'register')).toMatchObject({ ok: true });
  });
  it.each([
    { value: null, field: 'username' },
    { value: {}, field: 'username' },
    { value: { username: ' ' }, field: 'username' },
    { value: { ...input, username: 'a'.repeat(21) }, field: 'username' },
    { value: { ...input, username: '\u0000' }, field: 'username' },
    { value: { ...input, password: 1 }, field: 'password' },
    { value: { ...input, password: 'a'.repeat(5) }, field: 'password' },
    { value: { ...input, password: 'a'.repeat(129) }, field: 'password' },
  ])('rejects invalid registration field $field', ({ value, field }) => {
    expect(validateAuthInput(value, 'register')).toEqual({
      ok: false,
      error: { kind: 'validation', field },
    });
  });
  it('preserves passwords and accepts username/password maximum boundaries', () => {
    expect(
      validateAuthInput({ username: 'a'.repeat(20), password: `${'密'.repeat(42)}ab` }, 'register'),
    ).toMatchObject({ ok: true });
    expect(
      validateAuthInput({ ...input, password: '  private-password  ' }, 'register'),
    ).toMatchObject({ ok: true, data: { password: '  private-password  ' } });
    expect(validateAuthInput({ ...input, password: 'a' }, 'login')).toMatchObject({
      ok: true,
    });
    expect(validateAuthInput({ ...input, password: '' }, 'login')).toMatchObject({
      ok: false,
      error: { field: 'password' },
    });
  });
});

it('native gateway login bounds input without truncating usernames while preserving input case', () => {
  const fields = { username: '😀'.repeat(16), password: '😀'.repeat(32) };
  expect(validateAuthInput(fields, 'login')).toEqual({ ok: true, data: fields });
  expect(validateAuthInput({ ...fields, username: 'a'.repeat(20) }, 'login')).toMatchObject({
    ok: true,
  });
  expect(validateAuthInput({ ...fields, username: '😀'.repeat(21) }, 'login')).toEqual({
    ok: false,
    error: { kind: 'validation', field: 'username' },
  });
  expect(validateAuthInput({ ...fields, password: '😀'.repeat(129) }, 'login')).toEqual({
    ok: false,
    error: { kind: 'validation', field: 'password' },
  });
});

it('login does not strip whitespace and authenticate a different username', () => {
  expect(validateAuthInput({ ...input, username: ' aster ' }, 'login')).toEqual({
    ok: true,
    data: { ...input, username: ' aster ' },
  });
});

it('registration rejects padded usernames and preserves native gateway Unicode input case', () => {
  expect(validateAuthInput({ ...input, username: ' aster ' }, 'register')).toEqual({
    ok: false,
    error: { kind: 'validation', field: 'username' },
  });
  expect(validateAuthInput({ ...input, username: 'İAB' }, 'register')).toEqual({
    ok: true,
    data: { ...input, username: 'İAB' },
  });
});
