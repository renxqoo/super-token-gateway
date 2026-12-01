import { z } from 'zod'
import { type OnboardingRelease } from '@/api/releases'
import { createUuid } from '@/lib/uuid'
import {
  integer,
  requiredText,
  uuidSchema,
  weightSchema,
} from '@/lib/validation'
import { emptyModel, modelShape } from '@/features/models/model-shape'

const deploymentSchema = z.object({
  id: uuidSchema,
  channel_id: uuidSchema,
  upstream_model: requiredText('上游模型', 200),
  cost_version_id: uuidSchema,
  priority: integer('优先级', 0, 1000),
  weight: weightSchema,
})

export const onboardingSchema = z.object({
  ...modelShape,
  billing_price_id: uuidSchema,
  deployments: z
    .array(deploymentSchema)
    .min(1, '请至少添加一个部署')
    .max(32, '最多添加 32 个部署'),
})

export type OnboardingInput = z.input<typeof onboardingSchema>
export type OnboardingValues = z.output<typeof onboardingSchema>

export function emptyDeployment(): OnboardingInput['deployments'][number] {
  return {
    id: createUuid(),
    channel_id: '',
    upstream_model: '',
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
    deployments,
  }
}
