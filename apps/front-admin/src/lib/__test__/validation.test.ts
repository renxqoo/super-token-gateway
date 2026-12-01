import { describe, expect, it } from 'vitest'
import { jsonObjectText } from '../validation'

describe('jsonObjectText', () => {
  it('treats blank text as an empty object', () => {
    expect(jsonObjectText.parse('  ')).toEqual({})
  })

  it('accepts the largest exact integer and rejects the next one', () => {
    expect(
      jsonObjectText.safeParse('{"a":[{"b":9007199254740991}]}').success
    ).toBe(true)
    expect(
      jsonObjectText.safeParse('{"a":[{"b":9007199254740992}]}').success
    ).toBe(false)
  })

  it.each(['[]', 'null', '1', '{'])('rejects %s', (text) => {
    expect(jsonObjectText.safeParse(text).success).toBe(false)
  })
})
