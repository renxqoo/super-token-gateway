export type SvgPoint = {
  x: number
  y: number
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

export function buildMonotonePath(
  points: readonly SvgPoint[],
  bounds?: { minY: number; maxY: number }
): string {
  const n = points.length
  if (n === 0) return ''
  const first = points[0]!
  if (n === 1) return `M${first.x.toFixed(1)} ${first.y.toFixed(1)}`
  if (n === 2) {
    const second = points[1]!
    return `M${first.x.toFixed(1)} ${first.y.toFixed(1)} L${second.x.toFixed(1)} ${second.y.toFixed(1)}`
  }

  const dx: number[] = []
  const slopes: number[] = []
  for (let i = 0; i < n - 1; i += 1) {
    const p0 = points[i]!
    const p1 = points[i + 1]!
    const h = p1.x - p0.x || 1
    dx.push(h)
    slopes.push((p1.y - p0.y) / h)
  }

  const tangents = new Array<number>(n).fill(0)
  tangents[0] = slopes[0]!
  tangents[n - 1] = slopes[n - 2]!
  for (let i = 1; i < n - 1; i += 1) {
    const prev = slopes[i - 1]!
    const next = slopes[i]!
    if (prev * next <= 0) {
      tangents[i] = 0
    } else {
      tangents[i] = (prev + next) / 2
    }
  }

  for (let i = 0; i < n - 1; i += 1) {
    const d = slopes[i]!
    if (d === 0) {
      tangents[i] = 0
      tangents[i + 1] = 0
      continue
    }
    const alpha = tangents[i]! / d
    const beta = tangents[i + 1]! / d
    const sumSq = alpha * alpha + beta * beta
    if (sumSq > 9) {
      const scale = 3 / Math.sqrt(sumSq)
      tangents[i] = scale * alpha * d
      tangents[i + 1] = scale * beta * d
    }
  }

  const segments = [`M${first.x.toFixed(1)} ${first.y.toFixed(1)}`]
  for (let i = 0; i < n - 1; i += 1) {
    const p0 = points[i]!
    const p1 = points[i + 1]!
    const h = dx[i]!
    const c1x = p0.x + h / 3
    const rawC1y = p0.y + (tangents[i]! * h) / 3
    const c2x = p1.x - h / 3
    const rawC2y = p1.y - (tangents[i + 1]! * h) / 3
    const c1y = bounds ? clamp(rawC1y, bounds.minY, bounds.maxY) : rawC1y
    const c2y = bounds ? clamp(rawC2y, bounds.minY, bounds.maxY) : rawC2y
    segments.push(
      `C${c1x.toFixed(1)} ${c1y.toFixed(1)} ${c2x.toFixed(1)} ${c2y.toFixed(1)} ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`
    )
  }

  return segments.join(' ')
}
