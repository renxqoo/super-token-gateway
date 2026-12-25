import {
  isWechatPayUri,
  safeExternalHttpUrl,
} from '@gateway/console-ui/lib/safe-url'
import { describe, expect, it } from 'vitest'

describe('safeExternalHttpUrl', () => {
  it('permits valid http and https URLs', () => {
    expect(
      safeExternalHttpUrl('https://pay.example.test/checkout/1?a=b#c')
    ).toBe('https://pay.example.test/checkout/1?a=b#c')
    expect(safeExternalHttpUrl('http://127.0.0.1:8080/invoice.pdf')).toBe(
      'http://127.0.0.1:8080/invoice.pdf'
    )
  })

  it.each([
    null,
    undefined,
    '',
    '   ',
    'javascript:alert(1)',
    'JAVASCRIPT:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'file:///etc/passwd',
    'vbscript:msgbox(1)',
    'weixin://wxpay/bizpayurl?pr=abc123',
    '/relative/checkout',
    '\thttps://pay.example.test/checkout',
    'https://pay.example.test/checkout\nfoo',
    'https://pay.example.test/checkout\rfoo',
    'https://pay.example.test/\u0000checkout',
    'https://pay.example.test/\u007fcheckout',
  ])('returns null for unsafe or non-http URL %j', (raw) => {
    expect(safeExternalHttpUrl(raw)).toBeNull()
  })
})

describe('isWechatPayUri', () => {
  it('accepts valid weixin://wxpay/ URIs without control characters', () => {
    expect(isWechatPayUri('weixin://wxpay/bizpayurl?pr=abc123')).toBe(true)
    expect(isWechatPayUri('WEIXIN://WXPAY/bizpayurl?pr=XYZ')).toBe(true)
  })

  it.each([
    null,
    undefined,
    '',
    'https://pay.example.test/wxpay',
    'weixin://other/path',
    'javascript:alert(1)',
    'weixin://wxpay/bizpayurl\n?pr=abc',
    '\tweixin://wxpay/bizpayurl?pr=abc',
    'weixin://wxpay/\u0000abc',
  ])('rejects non-wechat or control-char URI %j', (raw) => {
    expect(isWechatPayUri(raw)).toBe(false)
  })
})
