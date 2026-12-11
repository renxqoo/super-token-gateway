import { z } from 'zod'
import { type PluginReleaseInput } from '@/api/plugins'
import { type JsonObject } from '@/api/shared'
import { createUuid } from '@/lib/uuid'
import { integer, jsonObjectText, uuidSchema } from '@/lib/validation'

const stepSchema = z.object({
  plugin_id: uuidSchema,
  priority: integer('优先级', 0, 1000),
  enabled: z.boolean(),
  charge_policy: z.enum(['DEFAULT', 'CHARGE_CUSTOMER', 'PLATFORM_ABSORB']),
})

const targetSchema = z
  .object({
    kind: z.enum(['CHANNEL', 'PLUGIN', 'ROUTE']),
    channel_id: z.string(),
    plugin_id: z.string(),
    route_id: z.string(),
    pipeline: z.array(stepSchema).max(20, '最多添加 20 个插件'),
  })
  .superRefine((value, ctx) => {
    const required = {
      CHANNEL: ['channel_id', 'plugin_id'],
      PLUGIN: ['plugin_id'],
      ROUTE: ['route_id'],
    } as const
    for (const path of required[value.kind])
      if (!uuidSchema.safeParse(value[path]).success)
        ctx.addIssue({
          code: 'custom',
          path: [path],
          message: '请选择或填写正确的 ID',
        })
  })

export const pluginReleaseSchema = z.object({
  targets: z
    .array(targetSchema)
    .min(1, '请至少添加一个发布目标')
    .max(50, '最多添加 50 个发布目标'),
  samples: jsonObjectText,
})

export type PluginReleaseFormInput = z.input<typeof pluginReleaseSchema>
export type PluginReleaseValues = z.output<typeof pluginReleaseSchema>
type Target = PluginReleaseValues['targets'][number]

export const emptyStep: Target['pipeline'][number] = {
  plugin_id: '',
  priority: 0,
  enabled: true,
  charge_policy: 'DEFAULT',
}

export const emptyTarget: Target = {
  kind: 'PLUGIN',
  channel_id: '',
  plugin_id: '',
  route_id: '',
  pipeline: [],
}

function toTarget(target: Target): JsonObject {
  switch (target.kind) {
    case 'CHANNEL':
      return {
        channel_id: target.channel_id,
        adapter_version_id: target.plugin_id,
      }
    case 'PLUGIN':
      return { plugin_id: target.plugin_id }
    case 'ROUTE':
      return {
        route_id: target.route_id,
        plugin_pipeline: target.pipeline.map(({ charge_policy, ...step }) => ({
          ...step,
          ...(charge_policy === 'DEFAULT' ? {} : { charge_policy }),
        })),
      }
  }
}

export function toPluginRelease(
  { targets, samples }: PluginReleaseValues,
  expectedEpoch: number
): PluginReleaseInput {
  return {
    id: createUuid(),
    expected_epoch: expectedEpoch,
    targets: targets.map(toTarget),
    samples,
  }
}
