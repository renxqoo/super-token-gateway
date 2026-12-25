import { resolveGatewayPublicOrigin } from '@gateway/console-ui/lib/gateway-origin'

export type QuickstartLocationLike = {
  origin: string
  port?: string
  protocol?: string
  hostname?: string
}

function normalizeLocation(loc?: QuickstartLocationLike) {
  if (!loc) return undefined
  if (loc.protocol && loc.hostname !== undefined && loc.port !== undefined) {
    return {
      origin: loc.origin,
      protocol: loc.protocol,
      hostname: loc.hostname,
      port: loc.port,
    }
  }
  try {
    const parsed = new URL(loc.origin)
    return {
      origin: loc.origin,
      protocol: loc.protocol ?? parsed.protocol,
      hostname: loc.hostname ?? parsed.hostname,
      port: loc.port ?? parsed.port,
    }
  } catch {
    return {
      origin: loc.origin,
      protocol: loc.protocol ?? 'http:',
      hostname: loc.hostname ?? '',
      port: loc.port ?? '',
    }
  }
}

export function resolveGatewayCurlOrigin(loc?: QuickstartLocationLike): string {
  return resolveGatewayPublicOrigin(
    import.meta.env.VITE_GATEWAY_ORIGIN,
    normalizeLocation(loc)
  )
}
