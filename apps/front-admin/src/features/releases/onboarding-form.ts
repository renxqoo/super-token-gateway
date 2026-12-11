import { z } from 'zod'
import { type OnboardingRelease } from '@/api/releases'
import { createUuid } from '@/lib/uuid'
import {
  integer,
  operationsSchema,
  requiredText,
  uuidSchema,
  weightSchema,
} from '@/lib/validation'
import { emptyModel, modelShape } from '@/features/models/model-shape'

const deploymentSchema = z.object({
  id: uuidSchema,
  channel_id: uuidSchema,
  upstream_model: requiredText('上游模型', 200),
  operation_allowlist: operationsSchema.nullable(),
  cost_version_id: uuidSchema,
  priority: integer('优先级', 0, 1000),
  weight: weightSchema,
})

export const onboardingSchema = z
  .object({
    ...modelShape,
    billing_price_id: uuidSchema,
    deployments: z
      .array(deploymentSchema)
      .min(1, '请至少添加一个部署')
      .max(32, '最多添加 32 个部署'),
  })
  .superRefine(({ operations, deployments }, ctx) => {
    const covered = new Set<string>()
    for (const [index, deployment] of deployments.entries()) {
      const effective = deployment.operation_allowlist ?? operations
      if (effective.some((operation) => !operations.includes(operation))) {
        ctx.addIssue({
          code: 'custom',
          path: ['deployments', index, 'operation_allowlist'],
          message: '部署只能选择模型已开放的 API',
        })
      }
      for (const operation of effective) covered.add(operation)
    }
    if (operations.some((operation) => !covered.has(operation))) {
      ctx.addIssue({
        code: 'custom',
        path: ['deployments'],
        message: '所有开放的 API 都需要至少一个部署',
      })
    }
  })

export type OnboardingInput = z.input<typeof onboardingSchema>
export type OnboardingValues = z.output<typeof onboardingSchema>

export function emptyDeployment(): OnboardingInput['deployments'][number] {
  return {
    id: createUuid(),
    channel_id: '',
    upstream_model: '',
    operation_allowlist: null,
    cost_version_id: '',
    priority: 0,
    weight: 1,
  }
}

export function onboardingDefaults(): OnboardingInput {
  return {
    ...emptyModel,
    billing_price_id: '',
    deployments: [emptyDeployment()],
  }
}

export function toOnboardingRelease(
  { billing_price_id, deployments, ...model }: OnboardingValues,
  expectedEpoch: number
): OnboardingRelease {
  return {
    id: createUuid(),
    expected_epoch: expectedEpoch,
    model,
    billing_price_id,
    deployments: deployments.map(({ operation_allowlist, ...deployment }) => ({
      ...deployment,
      ...(operation_allowlist !== null ? { operation_allowlist } : {}),
    })),
  }
}
