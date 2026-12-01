import { describe, expect, it } from 'vitest'
import { safeRedirect } from '../safe-redirect'

describe('safeRedirect', () => {
  it('keeps an internal path with its search and hash', () => {
    expect(safeRedirect('/charges?page=2#top')).toBe('/charges?page=2#top')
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
  ])('falls back to the home page for the unsafe target %j', (target) => {
    expect(safeRedirect(target)).toBe('/')
  })

  it.each(['/sign-in?redirect=/users', '/bootstrap'])(
    'does not return to the public page %s',
    (target) => {
      expect(safeRedirect(target)).toBe('/')
    }
  )
})
