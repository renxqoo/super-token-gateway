import { describe, expect, it, vi } from 'vitest'
import { resolveGatewayCurlOrigin } from '../quickstart'

describe('resolveGatewayCurlOrigin', () => {
  it('maps admin subdomain to api subdomain and local dev hosts to 127.0.0.1:8080', () => {
    vi.stubEnv('VITE_GATEWAY_ORIGIN', '')
    try {
      expect(
        resolveGatewayCurlOrigin({
          origin: 'https://admin.example.com',
          protocol: 'https:',
          hostname: 'admin.example.com',
          port: '',
        })
      ).toBe('https://api.example.com')

      expect(
        resolveGatewayCurlOrigin({
          origin: 'https://admin.example.com:8443',
          port: '8443',
        })
      ).toBe('https://api.example.com:8443')

      expect(
        resolveGatewayCurlOrigin({
          origin: 'http://localhost:5173',
          port: '5173',
        })
      ).toBe('http://127.0.0.1:8080')

      expect(
        resolveGatewayCurlOrigin({
          origin: 'http://127.0.0.1:5174',
          port: '5174',
        })
      ).toBe('http://127.0.0.1:8080')

      expect(
        resolveGatewayCurlOrigin({
          origin: 'https://gateway.example.com',
          port: '',
        })
      ).toBe('https://gateway.example.com')
    } finally {
      vi.unstubAllEnvs()
    }
  })
})
