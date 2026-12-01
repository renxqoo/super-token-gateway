import { z } from 'zod'
import { type Plugin, type PluginInput } from '@/api/plugins'
import { bytesToBase64 } from '@/lib/base64'
import { prettyJson } from '@/lib/json'
import {
  identifier,
  jsonObjectText,
  optionalText,
  requiredText,
} from '@/lib/validation'

const maxWasmBytes = 3_000_000

const kindsByCapability = {
  CONTENT: ['WASM', 'WEBHOOK'],
  PROVIDER: ['DECLARATIVE', 'WASM'],
  TOKENIZER: ['WASM'],
}

export const pluginFormSchema = z
  .object({
    name: identifier('插件名称'),
    version: requiredText('版本', 64),
    capability: z.enum(['CONTENT', 'PROVIDER', 'TOKENIZER']),
    kind: z.enum(['WASM', 'WEBHOOK', 'DECLARATIVE']),
    wasm: z
      .instanceof(File)
      .refine((file) => file.size > 0 && file.size <= maxWasmBytes, {
        error: 'WASM 文件不能为空，且不能超过 3 MB',
      })
      .optional(),
    webhook_config: jsonObjectText,
    provider_config: jsonObjectText,
    manifest: jsonObjectText,
    signature: optionalText('签名', 1024),
    signing_key_id: optionalText('签名密钥 ID', 120),
  })
  .superRefine((value, ctx) => {
    const issue = (path: string, message: string) =>
      ctx.addIssue({ code: 'custom', path: [path], message })
    if (!kindsByCapability[value.capability].includes(value.kind))
      issue('kind', '该插件能力不支持这种实现方式')
    if (value.kind === 'WASM' && !value.wasm) issue('wasm', '请选择 WASM 文件')
    if (
      value.kind === 'WEBHOOK' &&
      Object.keys(value.webhook_config).length === 0
    )
      issue('webhook_config', '请填写 Webhook 配置')
    if (
      value.capability === 'PROVIDER' &&
      Object.keys(value.provider_config).length === 0
    )
      issue('provider_config', '请填写供应商配置')
    if (value.capability === 'TOKENIZER' && !value.manifest.tokenizer)
      issue('manifest', '分词器的 manifest 必须包含 tokenizer')
  })

export function pluginFormDefaults(
  source?: Plugin
): z.input<typeof pluginFormSchema> {
  return {
    name: source?.name ?? '',
    version: '',
    capability: source?.capability ?? 'CONTENT',
    kind: source?.kind ?? 'WASM',
    wasm: undefined,
    webhook_config: prettyJson(source?.webhook_config),
    provider_config: prettyJson(source?.provider_config),
    manifest: prettyJson(source?.manifest),
    signature: '',
    signing_key_id: '',
  }
}

export async function toPluginInput({
  wasm,
  webhook_config,
  provider_config,
  ...values
}: z.output<typeof pluginFormSchema>): Promise<PluginInput> {
  return {
    ...values,
    ...(values.kind === 'WASM' && wasm
      ? {
          wasm_bytes_base64: bytesToBase64(
            new Uint8Array(await wasm.arrayBuffer())
          ),
        }
      : {}),
    ...(values.kind === 'WEBHOOK' ? { webhook_config } : {}),
    ...(values.capability === 'PROVIDER' ? { provider_config } : {}),
  }
}
