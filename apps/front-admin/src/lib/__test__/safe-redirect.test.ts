import { safeRedirect } from '@gateway/console-ui/lib/safe-redirect'
import { describe, expect, it } from 'vitest'

describe('safeRedirect', () => {
  it('keeps an internal path with its search and hash', () => {
    expect(safeRedirect('/orders?status=PAID#top')).toBe(
      '/orders?status=PAID#top'
    )
  })

  it.each([
    undefined,
    '',
    'charges',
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
  ])('falls back to the home page for the unsafe target %j', (target) => {
    expect(safeRedirect(target)).toBe('/')
  })

  it.each(['/sign-in?redirect=/users', '/quickstart', '/quickstart?step=2'])(
    'does not return to the public page %s',
    (target) => {
      expect(safeRedirect(target)).toBe('/')
    }
  )
})
