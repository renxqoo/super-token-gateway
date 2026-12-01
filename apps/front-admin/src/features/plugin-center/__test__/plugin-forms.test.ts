import { describe, expect, it } from 'vitest'
import {
  pluginFormDefaults,
  pluginFormSchema,
  toPluginInput,
} from '../plugin-form'
import {
  emptyTarget,
  pluginReleaseSchema,
  toPluginRelease,
} from '../plugin-release-form'

const pluginId = '33333333-3333-4333-8333-333333333333'
const routeId = '44444444-4444-4444-8444-444444444444'

const contentPlugin = (size: number) => ({
  ...pluginFormDefaults(),
  name: 'content-guard',
  version: '1.0.0',
  wasm: new File([new Uint8Array(size).fill(255)], 'guard.wasm'),
})

describe('plugin registration', () => {
  it('encodes the WASM file and omits configuration for other plugin types', async () => {
    const input = await toPluginInput(pluginFormSchema.parse(contentPlugin(3)))

    expect(input.wasm_bytes_base64).toBe('////')
    expect(input).not.toHaveProperty('webhook_config')
    expect(input).not.toHaveProperty('provider_config')
  })

  it.each([
    [0, false],
    [3_000_000, true],
    [3_000_001, false],
  ])('validates a %i byte WASM file as %s', (size, expected) => {
    expect(pluginFormSchema.safeParse(contentPlugin(size)).success).toBe(
      expected
    )
  })

  it('rejects an implementation that the capability does not support', () => {
    const tokenizer = {
      ...contentPlugin(3),
      capability: 'TOKENIZER',
      manifest: '{"tokenizer":{}}',
    }

    expect(pluginFormSchema.safeParse(tokenizer).success).toBe(true)
    expect(
      pluginFormSchema.safeParse({
        ...tokenizer,
        kind: 'WEBHOOK',
        webhook_config: '{"url":"https://hook.example"}',
      }).success
    ).toBe(false)
  })
})

describe('plugin release', () => {
  it('sends only the fields that belong to each target type', () => {
    const step = { plugin_id: pluginId, priority: 1, enabled: true }
    const values = pluginReleaseSchema.parse({
      samples: '{}',
      targets: [
        { ...emptyTarget, plugin_id: pluginId, route_id: routeId },
        {
          ...emptyTarget,
          kind: 'ROUTE',
          route_id: routeId,
          pipeline: [
            { ...step, charge_policy: 'DEFAULT' },
            { ...step, charge_policy: 'PLATFORM_ABSORB' },
          ],
        },
      ],
    })

    expect(toPluginRelease(values, 12)).toMatchObject({
      expected_epoch: 12,
      samples: {},
    })
    expect(toPluginRelease(values, 12).targets).toEqual([
      { plugin_id: pluginId },
      {
        route_id: routeId,
        plugin_pipeline: [step, { ...step, charge_policy: 'PLATFORM_ABSORB' }],
      },
    ])
  })

  it('rejects a channel target without a plugin', () => {
    const channel = { ...emptyTarget, kind: 'CHANNEL', channel_id: routeId }
    const parse = (target: object) =>
      pluginReleaseSchema.safeParse({ samples: '{}', targets: [target] })
        .success

    expect(parse(channel)).toBe(false)
    expect(parse({ ...channel, plugin_id: pluginId })).toBe(true)
  })
})
