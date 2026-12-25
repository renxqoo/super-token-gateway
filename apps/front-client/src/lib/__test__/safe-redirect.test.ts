import { safeRedirect } from '@gateway/console-ui/lib/safe-redirect'
import { describe, expect, it } from 'vitest'

describe('safeRedirect', () => {
  it('keeps an internal path with its search and hash', () => {
    expect(safeRedirect('/billing?tab=topup#latest')).toBe(
      '/billing?tab=topup#latest'
    )
  })

  it.each([
    undefined,
    '',
    'billing',
    'https://evil.example/',
    '//evil.example/',
    '/\\evil.example/',
    '/.//evil.example/',
    '/a/..//evil.example/',
    'javascript:alert(1)',
    '/\t/evil.com',
    '/\n/evil.com',
    '/\r/evil.com',
    '/a\u0000b',
    '/a\u007fb',
  ])('falls back to root for unsafe redirect target %j', (target) => {
    expect(safeRedirect(target)).toBe('/')
  })

  it.each([
    '/sign-in',
    '/sign-in?redirect=/billing',
    '/login',
    '/register?referral_code=ABC',
  ])('does not redirect back to auth page %s', (target) => {
    expect(safeRedirect(target)).toBe('/')
  })
})
