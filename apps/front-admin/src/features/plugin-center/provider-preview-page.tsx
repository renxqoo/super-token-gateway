import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import {
  type Control,
  type UseFormGetValues,
  type UseFormSetValue,
  useWatch,
} from 'react-hook-form'
import { pluginsApi } from '@/api'
import { playgroundExampleBody } from '@gateway/ai/playground'
import { type Operation } from '@gateway/ai/values'
import { type JsonObject } from '@/api/shared'
import {
  httpUrlSchema,
  identifier,
  integer,
  jsonObjectText,
  optionalUuid,
  requiredText,
} from '@/lib/validation'
import { JsonView } from '@/components/display/json-view'
import {
  ApiForm,
  ComboboxField,
  NumberField,
  SelectField,
  SwitchField,
  TextField,
  TextareaField,
} from '@/components/form'
import { PageLayout } from '@/components/page/page-layout'
import { SectionCard } from '@/components/page/section-card'
import { usePlugins } from '@/features/shared/entity-options'
import { operationOptions } from '@/features/shared/options'

const schema = z
  .object({
    provider: identifier('内置适配器').or(z.literal('')),
    adapter_version_id: optionalUuid,
    base_url: httpUrlSchema,
    operation: z.string().min(1, '请选择操作类型'),
    upstream_model: requiredText('上游模型', 200),
    stream: z.boolean(),
    output_bound: integer('输出上限', 1, Number.MAX_SAFE_INTEGER).optional(),
    client_body: jsonObjectText,
    request_policy: jsonObjectText,
    channel_adapter_config: jsonObjectText,
    adapter_overrides: jsonObjectText,
    mock_upstream_response: jsonObjectText,
  })
  .refine(
    ({ provider, adapter_version_id }) =>
      provider !== '' || adapter_version_id !== undefined,
    {
      path: ['provider'],
      message: '请选择适配器版本或填写内置适配器',
    }
  )

const optionalJsonKeys = [
  'request_policy',
  'channel_adapter_config',
  'adapter_overrides',
  'mock_upstream_response',
] as const

function formatExampleBody(operation: string): string {
  return JSON.stringify(playgroundExampleBody(operation as Operation), null, 2)
}

const exampleBody = formatExampleBody('chat')

function SyncOperationExampleBody({
  control,
  getValues,
  setValue,
}: {
  control: Control<z.input<typeof schema>, unknown, z.output<typeof schema>>
  getValues: UseFormGetValues<z.input<typeof schema>>
  setValue: UseFormSetValue<z.input<typeof schema>>
}) {
  const operation = useWatch({ control, name: 'operation' })
  const lastExample = useRef(exampleBody)
  useEffect(() => {
    const next = formatExampleBody(operation)
    if (
      getValues('client_body') === lastExample.current &&
      next !== lastExample.current
    ) {
      setValue('client_body', next, { shouldDirty: false })
    }
    lastExample.current = next
  }, [operation, getValues, setValue])
  return null
}

function toPreviewInput(values: z.output<typeof schema>): JsonObject {
  const body: JsonObject = { ...values }
  if (values.adapter_version_id) delete body.provider
  for (const key of optionalJsonKeys)
    if (Object.keys(values[key]).length === 0) delete body[key]
  return body
}

export function ProviderPreviewPage() {
  const plugins = usePlugins('PROVIDER')
  const [result, setResult] = useState<JsonObject | null>(null)
  return (
    <PageLayout
      title='供应商预览'
      description='预览发往上游的请求；填写模拟响应后，也可以检查响应解析结果。不会真正调用上游。'
    >
      <div className='grid items-start gap-6 xl:grid-cols-2'>
        <SectionCard title='预览参数'>
          <ApiForm
            schema={schema}
            defaultValues={{
              provider: '',
              adapter_version_id: '',
              base_url: '',
              operation: 'chat',
              upstream_model: '',
              stream: false,
              output_bound: undefined,
              client_body: exampleBody,
              request_policy: '{}',
              channel_adapter_config: '{}',
              adapter_overrides: '{}',
              mock_upstream_response: '{}',
            }}
            submitText='生成预览'
            successText='预览已生成'
            onSubmit={(values) => {
              setResult(null)
              return pluginsApi.previewProvider(toPreviewInput(values))
            }}
            onDone={({ data }) => setResult(data)}
          >
            {({ control, getValues, setValue }) => (
              <>
                <SyncOperationExampleBody
                  control={control}
                  getValues={getValues}
                  setValue={setValue}
                />
                <TextField
                  control={control}
                  name='provider'
                  label='内置适配器（可选）'
                  placeholder='填写内置适配器标识'
                />
                <ComboboxField
                  control={control}
                  name='adapter_version_id'
                  label='适配器版本（可选）'
                  options={plugins.options}
                  loading={plugins.loading}
                  emptyLabel='不指定'
                />
                <div className='full'>
                  <TextField
                    control={control}
                    name='base_url'
                    label='上游地址'
                    placeholder='https://'
                  />
                </div>
                <TextField
                  control={control}
                  name='upstream_model'
                  label='上游模型'
                />
                <SelectField
                  control={control}
                  name='operation'
                  label='操作类型'
                  options={operationOptions}
                />
                <NumberField
                  control={control}
                  name='output_bound'
                  label='输出上限（选填）'
                />
                <SwitchField control={control} name='stream' label='流式请求' />
                <div className='full'>
                  <TextareaField
                    control={control}
                    name='client_body'
                    label='客户端请求体（JSON）'
                    rows={8}
                    code
                  />
                </div>
                <div className='full'>
                  <TextareaField
                    control={control}
                    name='mock_upstream_response'
                    label='模拟上游响应（JSON，选填）'
                    description='格式为 {"status": 200, "body": {}}，也可以添加 headers。'
                    rows={6}
                    code
                  />
                </div>
                <div className='full'>
                  <TextareaField
                    control={control}
                    name='request_policy'
                    label='请求参数策略（JSON，选填）'
                    rows={4}
                    code
                  />
                </div>
                <TextareaField
                  control={control}
                  name='channel_adapter_config'
                  label='渠道适配器配置（JSON，选填）'
                  rows={4}
                  code
                />
                <TextareaField
                  control={control}
                  name='adapter_overrides'
                  label='路由适配器配置（JSON，选填）'
                  rows={4}
                  code
                />
              </>
            )}
          </ApiForm>
        </SectionCard>
        <SectionCard title='预览结果'>
          {result ? (
            <JsonView value={result} className='max-h-[75svh]' />
          ) : (
            <p className='text-sm text-muted-foreground'>
              填写参数并生成预览后，结果会显示在这里。
            </p>
          )}
        </SectionCard>
      </div>
    </PageLayout>
  )
}
