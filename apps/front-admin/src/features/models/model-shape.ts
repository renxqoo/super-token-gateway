import { z } from 'zod'
import {
  integer,
  modelNameSchema,
  operationsSchema,
  requiredText,
} from '@/lib/validation'

export const modelShape = {
  name: modelNameSchema,
  display_name: requiredText('显示名称', 150),
  provider_brand: requiredText('品牌', 80),
  description: z.string().max(2000, '描述不能超过 2000 个字符'),
  category: requiredText('分类', 64),
  context_length: integer('上下文长度', 1, 100_000_000),
  max_output_tokens: integer('最大输出 Token', 1, 10_000_000),
  operations: operationsSchema,
  routing_strategy: z.enum(['WEIGHTED', 'ROUND_ROBIN', 'LEAST_LATENCY']),
  tags: z
    .array(z.string().min(1).max(40, '单个标签不能超过 40 个字符'))
    .max(32, '最多添加 32 个标签'),
  is_public: z.boolean(),
}

export type ModelValues = z.input<z.ZodObject<typeof modelShape>>

export const emptyModel: ModelValues = {
  name: '',
  display_name: '',
  provider_brand: '',
  description: '',
  category: 'chat',
  context_length: 128_000,
  max_output_tokens: 32_768,
  operations: ['chat'],
  routing_strategy: 'WEIGHTED',
  tags: [],
  is_public: true,
}
