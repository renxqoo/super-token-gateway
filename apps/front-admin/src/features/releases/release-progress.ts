import { type ConfigNode } from '@/api/shared'

type ReleaseProgress = {
  state?: 'PENDING' | 'COMMITTED'
  config_epoch?: number
  current_configuration?: 'PENDING' | 'ACTIVE' | 'CHANGED'
  nodes?: ConfigNode[]
}

const pollMs = 3000
const maxPolls = 100

function isReleaseSettled(release: ReleaseProgress) {
  return (
    release.state !== 'PENDING' &&
    release.config_epoch !== undefined &&
    release.current_configuration !== 'PENDING' &&
    !release.nodes?.some((node) => node.status === 'PENDING')
  )
}

export function releasePollInterval(
  release: ReleaseProgress | undefined,
  updates: number
) {
  if (updates >= maxPolls) return false
  return release && isReleaseSettled(release) ? false : pollMs
}
