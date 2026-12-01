import { describe, expect, it } from 'vitest'
import { releasePollInterval } from '../release-progress'

const active = { config_epoch: 4, nodes: [] }

describe('releasePollInterval', () => {
  it.each([
    ['nothing has loaded', undefined],
    ['the release is pending', { state: 'PENDING' as const }],
    [
      'the configuration is pending',
      { ...active, current_configuration: 'PENDING' as const },
    ],
  ])('keeps polling while %s', (_label, release) => {
    expect(releasePollInterval(release, 1)).toBe(3000)
  })

  it('stops when the release is settled or the update limit is reached', () => {
    expect(releasePollInterval(active, 1)).toBe(false)
    expect(releasePollInterval({ state: 'PENDING' }, 99)).toBe(3000)
    expect(releasePollInterval({ state: 'PENDING' }, 100)).toBe(false)
  })
})
